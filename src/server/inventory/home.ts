import type { Pool } from "pg";
import { countOrderAlerts } from "../commerce/reconcile-scheduler.ts";
import {
  dayKey,
  STORE_TIME_ZONE,
} from "../../components/admin/presentation.ts";

type Db = Pick<Pool, "query">;

/** One home section. A failed query is "unavailable", never a zero count. */
export type HomeSection<T> =
  { status: "ready"; data: T } | { status: "unavailable" };

export interface SupplyAttention {
  active: number;
  out: number;
  low: number;
}
export interface CuringAttention {
  batches: number;
  units: number;
  /** Target date today or earlier. */
  ready: number;
  /** Curing with no target date: readiness is unknown, not zero. */
  undated: number;
  /** Earliest future target date (YYYY-MM-DD). */
  nextReadyDate: string | null;
}
export interface PickupAttention {
  needsAttention: number;
  needsAppointment: number;
  scheduled: number;
  nextAppointmentAt: string | null;
}
export interface ActivityItem {
  kind: "product" | "supply";
  id: string;
  at: string;
  type: string;
  subject: string;
  detail: string | null;
  /** Units for product movements, milligrams for supply movements. */
  delta: number;
}
export interface OperatorHome {
  generatedAt: string;
  today: string;
  orders: HomeSection<{ needsAttention: number }>;
  supplies: HomeSection<SupplyAttention>;
  curing: HomeSection<CuringAttention>;
  pickups: HomeSection<PickupAttention>;
  activity: HomeSection<ActivityItem[]>;
}

const ACTIVITY_LIMIT = 8;

async function section<T>(load: () => Promise<T>): Promise<HomeSection<T>> {
  try {
    return { status: "ready", data: await load() };
  } catch {
    return { status: "unavailable" };
  }
}

const count = (value: unknown) => {
  const number = Number(value ?? 0);
  if (!Number.isSafeInteger(number) || number < 0)
    throw new Error("Unexpected count");
  return number;
};

async function loadSupplies(db: Db): Promise<SupplyAttention> {
  const row = (
    await db.query(
      `SELECT count(*) AS active,
              count(*) FILTER (WHERE on_hand_mg = 0) AS out,
              count(*) FILTER (WHERE on_hand_mg > 0 AND on_hand_mg <= reorder_threshold_mg) AS low
         FROM supply_items WHERE NOT archived`,
    )
  ).rows[0];
  return {
    active: count(row?.active),
    out: count(row?.out),
    low: count(row?.low),
  };
}

async function loadCuring(db: Db, today: string): Promise<CuringAttention> {
  const row = (
    await db.query(
      `SELECT count(*) AS batches,
              COALESCE(sum(curing_units), 0) AS units,
              count(*) FILTER (WHERE cure_target_date <= $1::date) AS ready,
              count(*) FILTER (WHERE cure_target_date IS NULL) AS undated,
              min(cure_target_date) FILTER (WHERE cure_target_date > $1::date)::text AS next_ready
         FROM production_batches WHERE curing_status = 'curing'`,
      [today],
    )
  ).rows[0];
  return {
    batches: count(row?.batches),
    units: count(row?.units),
    ready: count(row?.ready),
    undated: count(row?.undated),
    nextReadyDate: typeof row?.next_ready === "string" ? row.next_ready : null,
  };
}

/** Same grouping as the Pickups desk (src/client/pickup-desk.ts classifyOrder). */
async function loadPickups(db: Db): Promise<PickupAttention> {
  const row = (
    await db.query(
      `WITH desk AS (
         SELECT CASE WHEN o.reconciliation_reason IS NOT NULL THEN 'reconciliation_required' ELSE o.state END AS state,
                b.order_key IS NOT NULL AS booked, b.status AS booking_status, b.starts_at, b.ends_at,
                (h.order_key IS NOT NULL AND h.resolved_at IS NULL) AS help
           FROM orders o
           LEFT JOIN pickup_bookings b ON b.order_key = o.order_key
           LEFT JOIN pickup_help_requests h ON h.order_key = o.order_key
          WHERE o.state IN ('paid', 'partially_refunded') OR b.order_key IS NOT NULL
       ), grouped AS (
         SELECT *, CASE
           WHEN help OR (booking_status = 'needs_review' AND state <> 'picked_up') THEN 'attention'
           WHEN state = 'picked_up' THEN 'picked-up'
           WHEN state = 'paid' AND NOT booked THEN 'needs-appointment'
           WHEN booking_status = 'scheduled' AND state IN ('paid', 'partially_refunded') THEN 'scheduled'
           ELSE 'other' END AS grp
           FROM desk
       )
       SELECT count(*) FILTER (WHERE grp = 'attention') AS attention,
              count(*) FILTER (WHERE grp = 'needs-appointment') AS needs_appointment,
              count(*) FILTER (WHERE grp = 'scheduled') AS scheduled,
              min(starts_at) FILTER (WHERE grp = 'scheduled' AND ends_at > now()) AS next_at
         FROM grouped`,
    )
  ).rows[0];
  const next = row?.next_at ? new Date(row.next_at) : null;
  return {
    needsAttention: count(row?.attention),
    needsAppointment: count(row?.needs_appointment),
    scheduled: count(row?.scheduled),
    nextAppointmentAt:
      next && !Number.isNaN(next.getTime()) ? next.toISOString() : null,
  };
}

async function loadActivity(db: Db): Promise<ActivityItem[]> {
  const rows = (
    await db.query(
      `SELECT * FROM (
         (SELECT 'product' AS kind, m.operation_id::text AS id, m.created_at AS at, m.movement_type AS type,
                 p.title AS subject, v.label AS detail, m.delta::float8 AS delta
            FROM inventory_movements m
            JOIN product_variants v ON v.variant_key = m.variant_key
            JOIN products p ON p.product_key = v.product_key
           ORDER BY m.created_at DESC, m.operation_id LIMIT ${ACTIVITY_LIMIT})
         UNION ALL
         (SELECT 'supply', m.movement_id::text, m.created_at, m.movement_type,
                 s.name, NULL, m.delta_mg::float8
            FROM supply_movements m
            JOIN supply_items s ON s.supply_key = m.supply_key
           ORDER BY m.created_at DESC, m.movement_id LIMIT ${ACTIVITY_LIMIT})
       ) recent ORDER BY at DESC, id LIMIT ${ACTIVITY_LIMIT}`,
    )
  ).rows;
  return rows.map((row) => {
    const at = new Date(row.at);
    if (Number.isNaN(at.getTime())) throw new Error("Unexpected timestamp");
    return {
      kind: row.kind === "supply" ? "supply" : "product",
      id: String(row.id),
      at: at.toISOString(),
      type: String(row.type ?? ""),
      subject: String(row.subject ?? ""),
      detail: row.detail === null ? null : String(row.detail),
      delta: Number(row.delta),
    };
  });
}

/** Reads every home section independently so one failing query hides only its own tile. */
export async function getOperatorHome(
  pool: Db,
  now: Date = new Date(),
  timeZone: string = STORE_TIME_ZONE,
): Promise<OperatorHome> {
  const today = dayKey(now.toISOString(), timeZone);
  const [orders, supplies, curing, pickups, activity] = await Promise.all([
    section(async () => ({ needsAttention: await countOrderAlerts(pool) })),
    section(() => loadSupplies(pool)),
    section(() => loadCuring(pool, today)),
    section(() => loadPickups(pool)),
    section(() => loadActivity(pool)),
  ]);
  return {
    generatedAt: now.toISOString(),
    today,
    orders,
    supplies,
    curing,
    pickups,
    activity,
  };
}

/** True when nothing could be read, so the page should fall back to Products. */
export function homeIsUnavailable(home: OperatorHome): boolean {
  return [
    home.orders,
    home.supplies,
    home.curing,
    home.pickups,
    home.activity,
  ].every((item) => item.status === "unavailable");
}
