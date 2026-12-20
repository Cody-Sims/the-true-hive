/*
 * Operator order page: the Pickup section (#pickup) of /inventory/orders/[id].
 * Reads one order's pickup view, hosts the shared slot picker inline, books
 * through the same frozen-request writer as the Pickups desk (idempotent,
 * exact retry after an unknown outcome, stale revisions refused) and owns the
 * "Customer access" revoke action.
 */
import type { AdminOrder } from "../domain/admin.ts";
import type {
  OperatorPickupOrder,
  PickupAvailability,
  PickupBooking,
  PickupSettings,
  PublicPickupSite,
} from "../domain/pickup.ts";
import {
  STATUS_ICON_PATHS,
  TONE_ICONS,
} from "../components/admin/presentation.ts";
import { confirmDialog } from "./confirm-dialog.ts";
import { hydrateLocalTimes } from "./local-time.ts";
import { applyOrderUpdate } from "./order-detail.ts";
import {
  PickupWriter,
  pickupRead,
  record,
  revision,
  siteDate,
} from "./pickup-state.ts";
import type { WriteResult } from "./pickup-state.ts";
import { mountSlotPicker } from "./slot-picker.ts";
import {
  REVOKE_COPY,
  UNKNOWN_OUTCOME_MESSAGE,
  pickupBadge,
} from "./order-pickup-view.ts";

interface OrderPickupView {
  settings: PickupSettings;
  order: OperatorPickupOrder;
  stockLocationLabel: string;
}

const zoneWorks = (zone: string) => {
  try {
    siteDate(zone);
    return true;
  } catch {
    return false;
  }
};

function validSite(value: unknown): value is PublicPickupSite {
  return (
    record(value) &&
    typeof value["key"] === "string" &&
    typeof value["label"] === "string" &&
    typeof value["area"] === "string" &&
    typeof value["timezone"] === "string" &&
    zoneWorks(value["timezone"]) &&
    revision(value["revision"])
  );
}

function validBooking(value: unknown, orderId: string): value is PickupBooking {
  return (
    record(value) &&
    typeof value["id"] === "string" &&
    value["orderId"] === orderId &&
    typeof value["siteLabel"] === "string" &&
    typeof value["timezone"] === "string" &&
    zoneWorks(value["timezone"]) &&
    Number.isFinite(Date.parse(String(value["startsAt"]))) &&
    Number.isFinite(Date.parse(String(value["endsAt"]))) &&
    ["scheduled", "needs_review", "completed"].includes(
      String(value["status"]),
    ) &&
    revision(value["revision"])
  );
}

function validView(value: unknown, orderId: string): value is OrderPickupView {
  if (
    !record(value) ||
    !record(value["settings"]) ||
    typeof value["settings"]["enabled"] !== "boolean" ||
    !record(value["order"]) ||
    typeof value["stockLocationLabel"] !== "string"
  )
    return false;
  const order = value["order"];
  return (
    order["id"] === orderId &&
    typeof order["state"] === "string" &&
    revision(order["revision"]) &&
    typeof order["helpRequested"] === "boolean" &&
    typeof order["buyerAccessRevoked"] === "boolean" &&
    Array.isArray(order["sites"]) &&
    order["sites"].every(validSite) &&
    (order["booking"] === null || validBooking(order["booking"], orderId))
  );
}

function validAvailability(
  value: unknown,
  siteKey: string,
): value is PickupAvailability {
  if (!record(value) || !validSite(value["site"])) return false;
  const site = value["site"];
  return (
    site.key === siteKey &&
    revision(value["settingsRevision"]) &&
    revision(value["orderRevision"]) &&
    (value["bookingRevision"] === null || revision(value["bookingRevision"])) &&
    Array.isArray(value["slots"]) &&
    value["slots"].length <= 512 &&
    value["slots"].every(
      (slot: unknown) =>
        record(slot) &&
        typeof slot["id"] === "string" &&
        slot["siteKey"] === siteKey &&
        slot["siteRevision"] === site.revision &&
        slot["timezone"] === site.timezone &&
        typeof slot["date"] === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(slot["date"]) &&
        Number.isFinite(Date.parse(String(slot["startsAt"]))) &&
        Number.isFinite(Date.parse(String(slot["endsAt"]))) &&
        typeof slot["label"] === "string",
    )
  );
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  className = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function icon(path: string, className: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
}

function noticeBox(text: string, tone: "info" | "warn" | "bad" = "info") {
  const node = el("div", "", "inventory-notice");
  node.dataset["tone"] = tone;
  node.setAttribute("role", tone === "bad" ? "alert" : "status");
  node.append(
    icon(STATUS_ICON_PATHS[TONE_ICONS[tone]], "inventory-notice-icon"),
    el("div", text, "inventory-notice-body"),
  );
  return node;
}

export function initOrderPickup(root: HTMLElement) {
  if (root.dataset["pickupReady"]) return;
  const orderId = root.dataset["orderId"] ?? "";
  const csrf =
    document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
      ?.content ?? "";
  const summary = root.querySelector<HTMLElement>("[data-pickup-summary]");
  const help = root.querySelector<HTMLElement>("[data-pickup-help]");
  const actions = root.querySelector<HTMLElement>("[data-pickup-actions]");
  const host = root.querySelector<HTMLElement>("[data-pickup-picker]");
  const status = root.querySelector<HTMLElement>("[data-pickup-status]");
  const retry = root.querySelector<HTMLButtonElement>("[data-pickup-retry]");
  const access = root.querySelector<HTMLElement>("[data-pickup-access]");
  const stock = root.querySelector<HTMLElement>("[data-pickup-stock]");
  if (
    !orderId ||
    !summary ||
    !help ||
    !actions ||
    !host ||
    !status ||
    !retry ||
    !access
  )
    return;
  root.dataset["pickupReady"] = "true";
  const detail = root.closest<HTMLElement>("[data-order-detail]");
  const renderedRevision = Number(
    document.querySelector("[data-order-revision]")?.textContent,
  );
  const writer = new PickupWriter();
  let view: OrderPickupView | null = null;
  let picker: { destroy(): void; reset(): void } | null = null;
  let pending = false;
  let reading = false;

  function feedback(text: string, error = false) {
    status!.textContent = text;
    status!.dataset["tone"] = error ? "error" : "normal";
  }
  function locked() {
    return pending || reading || Boolean(writer.frozen);
  }
  function syncLocks() {
    for (const control of root.querySelectorAll<HTMLButtonElement>(
      "[data-pickup-choose], [data-pickup-revoke]",
    ))
      control.disabled = locked();
  }
  function closePicker() {
    picker?.destroy();
    picker = null;
    host!.hidden = true;
    host!.replaceChildren();
    delete detail?.dataset["pickupEditing"];
    root
      .querySelector<HTMLButtonElement>("[data-pickup-choose]")
      ?.setAttribute("aria-expanded", "false");
    renderChooseLabel();
  }

  function renderSummary(current: OrderPickupView) {
    const { order } = current;
    const booking = order.booking;
    const badge = pickupBadge(booking, order.state, order.sites.length > 0);
    const pill = root.querySelector<HTMLElement>("[data-pickup-badge]");
    if (pill) {
      pill.dataset["tone"] = badge.tone;
      pill.replaceChildren(
        icon(STATUS_ICON_PATHS[badge.icon], "inventory-badge-icon"),
        el("span", badge.label, "inventory-badge-text"),
      );
    }
    const body = el("div", "", "order-pickup-current");
    if (booking) {
      const time = el("time", "", "order-pickup-when");
      time.dateTime = booking.startsAt;
      time.dataset["pickupStart"] = booking.startsAt;
      time.dataset["pickupEnd"] = booking.endsAt;
      time.dataset["siteZone"] = booking.timezone;
      time.textContent = booking.startsAt;
      body.append(time, el("span", booking.siteLabel, "order-pickup-site"));
    } else
      body.append(
        el("span", "No pickup time is booked yet.", "order-pickup-empty"),
      );
    summary!.replaceChildren(body);
    hydrateLocalTimes(summary!);
    if (stock)
      stock.textContent = `Stock comes from ${current.stockLocationLabel}.`;
  }

  function renderHelp(current: OrderPickupView) {
    const { order } = current;
    help!.replaceChildren();
    help!.hidden = true;
    const booking = order.booking;
    if (booking?.status === "needs_review" && order.state !== "picked_up")
      help!.append(
        noticeBox(
          "This time needs review. The customer has not been told it may change.",
          "warn",
        ),
      );
    if (order.helpRequested)
      help!.append(
        noticeBox(
          "The customer asked for help with pickup. Nothing has been promised.",
          "warn",
        ),
      );
    help!.hidden = !help!.children.length;
  }

  function renderChooseLabel() {
    const choose = root.querySelector<HTMLButtonElement>(
      "[data-pickup-choose]",
    );
    if (!choose || !view) return;
    choose.textContent = picker
      ? "Close"
      : view.order.booking
        ? "Change time"
        : "Choose a time";
    choose.dataset["variant"] =
      picker || view.order.booking ? "secondary" : "primary";
  }

  function renderActions(current: OrderPickupView) {
    const { order } = current;
    actions!.replaceChildren();
    if (order.sites.length) {
      const choose = el("button", "", "inventory-btn");
      choose.type = "button";
      choose.dataset["pickupChoose"] = "";
      choose.setAttribute("aria-expanded", picker ? "true" : "false");
      choose.setAttribute("aria-controls", host!.id);
      choose.addEventListener("click", () => {
        if (picker) {
          closePicker();
          choose.focus();
        } else openPicker();
      });
      actions!.append(choose);
      renderChooseLabel();
      if (!current.settings.enabled)
        actions!.append(
          el(
            "p",
            "Customer scheduling is off. You can still book paid orders here.",
            "order-help",
          ),
        );
      return;
    }
    const eligible =
      order.state === "paid" || order.state === "partially_refunded";
    if (eligible && !order.booking) {
      const note = el("p", "No pickup point serves this order yet. ", "");
      const add = el(
        "a",
        "Add one in Locations & pickup",
        "inventory-text-link",
      );
      add.href = "/inventory/locations";
      note.append(add, ".");
      actions!.append(note);
    } else if (!eligible && !order.booking)
      actions!.append(
        el(
          "p",
          "Pickup times can only be set for paid orders waiting for collection.",
          "order-help",
        ),
      );
    else if (order.state === "picked_up")
      actions!.append(
        el(
          "p",
          "This order was collected, so its time is final.",
          "order-help",
        ),
      );
  }

  function renderAccess(current: OrderPickupView) {
    const { order } = current;
    access!.replaceChildren(el("h3", "Customer access"));
    access!.append(
      order.buyerAccessRevoked
        ? el(
            "p",
            "Buyer browser access was revoked. Payment and booking are unchanged.",
            "order-help",
          )
        : el(
            "p",
            "Revoking stops the buyer's original browser from opening this order. Payment and booking are unchanged. This cannot be undone here.",
            "order-help",
          ),
    );
    if (!order.buyerAccessRevoked) {
      const revoke = el("button", "Revoke buyer access", "inventory-btn");
      revoke.type = "button";
      revoke.dataset["variant"] = "danger";
      revoke.dataset["pickupRevoke"] = "";
      revoke.addEventListener("click", () => {
        if (locked()) return;
        void confirmDialog({
          title: REVOKE_COPY.title,
          message: REVOKE_COPY.message,
          confirmLabel: REVOKE_COPY.confirmLabel,
          tone: "danger",
          returnFocus: revoke,
        }).then((approved) => {
          if (approved && !locked() && view)
            void run(
              "/api/admin/pickup/access",
              {
                operationId: crypto.randomUUID(),
                orderId,
                expectedOrderRevision: view.order.revision,
              },
              "Customer access revoked.",
            );
        });
      });
      access!.append(revoke);
    }
    access!.hidden = false;
  }

  // Other forms keep the revision this page rendered with, so a change made in another
  // session is refused by the server instead of being silently adopted here.
  function reportDrift(order: OperatorPickupOrder) {
    if (!detail) return;
    if (order.state !== detail.dataset["state"]) {
      applyOrderUpdate({
        state: order.state,
        revision: order.revision,
      } as AdminOrder);
      return;
    }
    if (renderedRevision === order.revision) return;
    const updated = detail.querySelector<HTMLElement>("[data-order-updated]");
    const text = detail.querySelector<HTMLElement>("[data-order-updated-text]");
    if (!updated || !text) return;
    text.textContent =
      "This order was changed in another session. Reload to see the latest before recording a pickup.";
    updated.hidden = false;
  }

  function render(current: OrderPickupView) {
    view = current;
    renderSummary(current);
    renderHelp(current);
    renderActions(current);
    renderAccess(current);
    reportDrift(current.order);
    syncLocks();
  }

  async function load(after = ""): Promise<boolean> {
    if (reading || pending) return false;
    reading = true;
    syncLocks();
    try {
      const value = await pickupRead(`/api/admin/pickup/orders/${orderId}`);
      if (!validView(value, orderId))
        throw new Error(
          "Pickup records could not be verified. No change has been assumed.",
        );
      render(value);
      if (writer.frozen)
        feedback(
          "Current server records reloaded. The earlier request's outcome is still unknown. Retry the exact request to resolve it; do not make a replacement request.",
          true,
        );
      else feedback(after);
      return true;
    } catch (error) {
      feedback(
        `${error instanceof Error ? error.message : "Pickup records are unavailable."} Existing bookings have not been assumed changed.`,
        true,
      );
      if (!view) {
        const again = el("button", "Try again", "inventory-btn");
        again.type = "button";
        again.dataset["variant"] = "secondary";
        again.dataset["pickupReload"] = "";
        again.addEventListener("click", () => void load());
        actions!.replaceChildren(again);
      }
      return false;
    } finally {
      reading = false;
      syncLocks();
    }
  }

  function showUnknown() {
    closePicker();
    retry!.hidden = !writer.frozen;
    feedback(UNKNOWN_OUTCOME_MESSAGE, true);
    syncLocks();
  }

  /** Sends or retries the frozen write and settles the page; resolves true once the server confirmed it. */
  async function settle(
    start: () => Promise<WriteResult>,
    done: string,
  ): Promise<WriteResult> {
    pending = true;
    retry!.disabled = true;
    syncLocks();
    let result: WriteResult;
    try {
      result = await start();
    } catch (error) {
      pending = false;
      retry!.disabled = false;
      syncLocks();
      feedback(
        error instanceof Error
          ? error.message
          : "The request could not be prepared.",
        true,
      );
      return { kind: "blocked" };
    }
    pending = false;
    retry!.disabled = false;
    if (result.kind === "uncertain" || result.kind === "blocked") {
      showUnknown();
      return result;
    }
    retry!.hidden = true;
    if (result.kind === "rejected") {
      syncLocks();
      feedback(
        `${result.error.message} Nothing was written. Current records are being reloaded; no replacement was booked.`,
        true,
      );
      const message = status!.textContent ?? "";
      if (await load()) feedback(message, true);
      return result;
    }
    // A replay can predate later edits: never replace authoritative UI with its receipt.
    closePicker();
    syncLocks();
    await load(done);
    root
      .querySelector<HTMLButtonElement>("[data-pickup-choose]")
      ?.focus({ preventScroll: true });
    return result;
  }

  async function run(
    path: string,
    payload: Record<string, unknown>,
    done: string,
  ): Promise<WriteResult> {
    if (locked()) return { kind: "blocked" };
    feedback("Saving a frozen request. Keep this page open…");
    return settle(() => writer.send(path, payload, orderId, csrf), done);
  }

  retry.addEventListener("click", () => {
    if (!writer.frozen || pending || reading) return;
    feedback("Retrying the exact frozen request…");
    void settle(
      () => writer.retry(csrf),
      "Saved. Current server records reloaded.",
    );
  });

  function openPicker() {
    if (!view || picker || locked()) return;
    const current = view;
    host!.hidden = false;
    if (detail) detail.dataset["pickupEditing"] = "true";
    const booking = current.order.booking;
    picker = mountSlotPicker(host!, {
      mode: "operator",
      sites: current.order.sites,
      current: booking
        ? {
            siteKey: booking.siteKey,
            startsAt: booking.startsAt,
            endsAt: booking.endsAt,
          }
        : null,
      loadWeek: async (siteKey, from) => {
        const query = new URLSearchParams({
          orderId,
          siteKey,
          from,
          days: "7",
        });
        const value = await pickupRead(
          `/api/admin/pickup/availability?${query}`,
        );
        if (!validAvailability(value, siteKey))
          throw new Error(
            "Availability could not be verified. Refresh choices.",
          );
        return value;
      },
      confirm: async (slot, availability) => {
        if (locked()) throw new Error("Another pickup change is in progress.");
        const result = await run(
          "/api/admin/pickup/booking",
          {
            operationId: crypto.randomUUID(),
            orderId,
            siteKey: availability.site.key,
            date: slot.date,
            slotId: slot.id,
            expectedOrderRevision: availability.orderRevision,
            expectedSiteRevision: slot.siteRevision,
            expectedSettingsRevision: availability.settingsRevision,
            expectedBookingRevision: availability.bookingRevision,
          },
          "Pickup time saved.",
        );
        if (result.kind === "rejected")
          throw new Error(
            `${result.error.message} Nothing was written. Refresh the times and choose again.`,
          );
        // An unknown outcome tears the picker down; anything else unsaved is an error.
        if (result.kind === "blocked" && !writer.frozen)
          throw new Error(
            status!.textContent || "That time could not be saved. Try again.",
          );
      },
    });
    renderChooseLabel();
    root
      .querySelector<HTMLButtonElement>("[data-pickup-choose]")
      ?.setAttribute("aria-expanded", "true");
    host!.scrollIntoView({ block: "nearest" });
  }

  void load();
}

if (typeof document !== "undefined") {
  for (const root of document.querySelectorAll<HTMLElement>(
    "[data-order-pickup]",
  ))
    initOrderPickup(root);
}
