import type {
  AdminPickupDashboard,
  CustomerPickupContext,
  CustomerPickupOrder,
  OperatorPickupOrder,
  PickupAvailability,
  PickupSite,
  PickupSiteFields,
  PickupSiteImpact,
  PickupWindow,
  PublicPickupSite,
} from "../domain/pickup.ts";
import {
  appointmentWindow,
  classifyOrder,
  customerLabel,
  deskFilterHref,
  deskGroups,
  isToday,
  parseDeskFilter,
  searchText,
  sortDeskOrders,
} from "./pickup-desk.ts";
import {
  STATUS_ICON_PATHS,
  TONE_ICONS,
  itemsSummary,
  shortOrderId,
} from "../components/admin/presentation.ts";
import { confirmDialog } from "./confirm-dialog.ts";
import { describePolicy, summarizeWeek, windowsLabel } from "./pickup-hours.ts";
import type { StatusIcon } from "../components/admin/presentation.ts";
import type { DeskGroupKey, DeskStatus } from "./pickup-desk.ts";
import {
  PickupWriter,
  pickupRead,
  pickupTime,
  record,
  revision,
  shiftDate,
  siteDate,
} from "./pickup-state.ts";
import type { WriteResult } from "./pickup-state.ts";
import { NO_BUYER_SESSION_MESSAGE } from "./pickup-state.ts";

type Order = CustomerPickupOrder | OperatorPickupOrder;
const weekdays = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  className = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  if (tag === "button") {
    node.classList.add("inventory-btn");
    node.dataset["variant"] ||= "primary";
  }
  return node;
}
type ButtonVariant = "primary" | "secondary" | "danger";
function button(
  text: string,
  action: () => void,
  variant: boolean | ButtonVariant = false,
) {
  const kind: ButtonVariant =
    variant === true ? "secondary" : variant === false ? "primary" : variant;
  const node = el("button", text);
  node.dataset["variant"] = kind;
  if (kind === "secondary") node.classList.add("pickup-secondary");
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}
function svgIcon(icon: StatusIcon, className: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", STATUS_ICON_PATHS[icon]);
  svg.append(path);
  return svg;
}
function notice(text: string, tone: "info" | "warn" | "bad" = "info") {
  const node = el("div", "", "inventory-notice");
  node.dataset["tone"] = tone;
  node.setAttribute("role", tone === "bad" ? "alert" : "status");
  node.append(
    svgIcon(TONE_ICONS[tone], "inventory-notice-icon"),
    el("div", text, "inventory-notice-body"),
  );
  return node;
}
function link(text: string, href: string) {
  const node = el("a", text);
  node.href = href;
  return node;
}
function statusBadge(label: string, tone: string, icon: StatusIcon) {
  const badge = el("span", "", "inventory-badge");
  badge.dataset["tone"] = tone;
  badge.append(svgIcon(icon, "inventory-badge-icon"), label);
  return badge;
}
function field(label: string, control: HTMLElement) {
  const node = el("label", label);
  node.append(control);
  return node;
}
function option(value: string, text: string) {
  const node = el("option", text);
  node.value = value;
  return node;
}
function checkbox(label: string) {
  const input = el("input");
  input.type = "checkbox";
  const wrapper = field(label, input);
  wrapper.className = "pickup-check";
  wrapper.prepend(input);
  return { input, wrapper };
}
function textInput(type: string, value = "") {
  const node = el("input");
  node.type = type;
  node.value = value;
  return node;
}
function isSite(value: unknown): value is PublicPickupSite {
  if (
    !record(value) ||
    typeof value["key"] !== "string" ||
    typeof value["label"] !== "string" ||
    typeof value["area"] !== "string" ||
    typeof value["timezone"] !== "string" ||
    !revision(value["revision"])
  )
    return false;
  try {
    siteDate(value["timezone"]);
    return true;
  } catch {
    return false;
  }
}
function isConfiguredSite(value: unknown): value is PickupSite {
  if (!record(value)) return false;
  const fields = value;
  if (!isSite(value)) return false;
  const week = fields["weekly"];
  const dates = fields["exceptions"];
  const validWindows = (windows: unknown) =>
    Array.isArray(windows) &&
    windows.length <= 4 &&
    windows.every(
      (window: unknown) =>
        record(window) &&
        typeof window["start"] === "string" &&
        typeof window["end"] === "string" &&
        /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(window["start"]) &&
        /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(window["end"]),
    );
  return (
    typeof fields["active"] === "boolean" &&
    typeof fields["privateInstructions"] === "string" &&
    Array.isArray(fields["stockLocationKeys"]) &&
    fields["stockLocationKeys"].length <= 20 &&
    fields["stockLocationKeys"].every(
      (key: unknown) => typeof key === "string",
    ) &&
    typeof fields["slotMinutes"] === "number" &&
    [15, 30, 60].includes(fields["slotMinutes"]) &&
    [
      "capacity",
      "noticeHours",
      "horizonDays",
      "rescheduleCutoffHours",
      "travelBufferMinutes",
    ].every(
      (key) => Number.isSafeInteger(fields[key]) && Number(fields[key]) >= 0,
    ) &&
    record(week) &&
    Object.keys(week).length === 7 &&
    Array.from({ length: 7 }, (_, day) => String(day)).every((day) =>
      validWindows(week[day]),
    ) &&
    record(dates) &&
    Object.keys(dates).length <= 128 &&
    Object.entries(dates).every(
      ([date, windows]) =>
        /^\d{4}-\d{2}-\d{2}$/.test(date) && validWindows(windows),
    )
  );
}
function isOrder(value: unknown): value is Order {
  if (
    !record(value) ||
    typeof value["id"] !== "string" ||
    typeof value["state"] !== "string" ||
    !revision(value["revision"]) ||
    typeof value["helpRequested"] !== "boolean" ||
    !Array.isArray(value["sites"]) ||
    !value["sites"].every(isSite)
  )
    return false;
  const booking = value["booking"];
  return (
    booking === null ||
    (record(booking) &&
      typeof booking["id"] === "string" &&
      booking["orderId"] === value["id"] &&
      typeof booking["siteLabel"] === "string" &&
      typeof booking["timezone"] === "string" &&
      Number.isFinite(Date.parse(String(booking["startsAt"]))) &&
      Number.isFinite(Date.parse(String(booking["endsAt"]))) &&
      ["scheduled", "needs_review", "completed"].includes(
        String(booking["status"]),
      ) &&
      revision(booking["revision"]))
  );
}
function isAvailability(
  value: unknown,
  siteKey: string,
): value is PickupAvailability {
  if (!record(value) || !isSite(value["site"])) return false;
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
function validImpact(value: unknown): value is PickupSiteImpact {
  return (
    record(value) &&
    typeof value["ack"] === "string" &&
    /^[a-f0-9]{64}$/.test(value["ack"]) &&
    Array.isArray(value["bookings"]) &&
    value["bookings"].length > 0 &&
    value["bookings"].every(
      (booking: unknown) =>
        record(booking) &&
        typeof booking["orderId"] === "string" &&
        typeof booking["bookingId"] === "string" &&
        typeof booking["siteLabel"] === "string" &&
        Number.isFinite(Date.parse(String(booking["startsAt"]))) &&
        Array.isArray(booking["reasons"]) &&
        booking["reasons"].every(
          (reason: unknown) => typeof reason === "string",
        ),
    )
  );
}

export function initPickup(root: HTMLElement) {
  if (root.dataset["pickupReady"]) return;
  const admin = root.dataset["pickupMode"] === "admin";
  const liveCheckout =
    (root.dataset["checkoutMode"] ??
      root.closest<HTMLElement>("[data-checkout-mode]")?.dataset[
        "checkoutMode"
      ]) === "stripe-live";
  const locationsView = root.dataset["pickupView"] === "locations";
  const fixedLocation = root.dataset["pickupFixedLocation"] === "true";
  let selectedStock = root.dataset["pickupLocation"] ?? "";
  if (admin && root.dataset["pickupAuthorized"] !== "true") return;
  root.dataset["pickupReady"] = "true";
  const content = root.querySelector<HTMLElement>("[data-pickup-content]")!;
  const status = root.querySelector<HTMLElement>("[data-pickup-status]")!;
  const refresh = root.querySelector<HTMLButtonElement>(
    "[data-pickup-refresh]",
  )!;
  const retry = root.querySelector<HTMLButtonElement>("[data-pickup-retry]")!;
  let csrf = admin
    ? (document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
        ?.content ?? "")
    : "";
  if (admin && !csrf) {
    status.textContent =
      "A verified inventory session is required. Sign in again.";
    refresh.disabled = true;
    return;
  }
  const writer = new PickupWriter();
  const base = admin ? "/api/admin/pickup" : "/api/pickup";
  let dashboard: AdminPickupDashboard | null = null;
  let pending = false;
  let reading = false;
  let deskFilter = admin
    ? parseDeskFilter(location.search, [
        "today",
        ...deskGroups.map((group) => group.key),
      ])
    : "all";
  // The search term rides along in ?q= so a reload or back keeps it.
  let deskQuery = admin
    ? (new URLSearchParams(location.search).get("q") ?? "").slice(0, 80)
    : "";
  let deskRefilter: (() => void) | null = null;
  let reviewPanel: HTMLElement | null = null;
  let siteEditor: HTMLElement | null = null;
  let siteEditorForm: HTMLFormElement | null = null;
  let siteEditGeneration = 0;
  const disabled = new Map<
    | HTMLInputElement
    | HTMLSelectElement
    | HTMLTextAreaElement
    | HTMLButtonElement,
    boolean
  >();

  function feedback(text: string, error = false) {
    status.textContent = text;
    status.dataset["tone"] = error ? "error" : "normal";
  }
  function lock() {
    for (const control of content.querySelectorAll<
      | HTMLInputElement
      | HTMLSelectElement
      | HTMLTextAreaElement
      | HTMLButtonElement
    >("input, select, textarea, button")) {
      if (!disabled.has(control)) disabled.set(control, control.disabled);
      control.disabled = true;
    }
  }
  function unlock() {
    for (const [control, wasDisabled] of disabled)
      control.disabled = wasDisabled;
    disabled.clear();
  }
  function resetEditor() {
    siteEditGeneration++;
    siteEditor?.remove();
    siteEditor = null;
    siteEditorForm = null;
  }
  function clearReview() {
    reviewPanel?.remove();
    reviewPanel = null;
  }
  async function load(after = "") {
    if (reading || pending || reviewPanel) return false;
    siteEditGeneration++;
    reading = true;
    refresh.disabled = true;
    try {
      const value = await pickupRead(admin ? base : `${base}/context`);
      if (
        !record(value) ||
        !Array.isArray(value["orders"]) ||
        !value["orders"].every(isOrder)
      )
        throw new Error(
          "Pickup records could not be verified. No change has been assumed.",
        );
      if (admin) {
        if (
          !record(value["settings"]) ||
          typeof value["settings"]["enabled"] !== "boolean" ||
          !revision(value["settings"]["revision"]) ||
          !Array.isArray(value["sites"]) ||
          value["sites"].length > 50 ||
          !value["sites"].every(isConfiguredSite) ||
          !Array.isArray(value["stockLocations"]) ||
          !value["stockLocations"].every(
            (location: unknown) =>
              record(location) &&
              typeof location["key"] === "string" &&
              typeof location["label"] === "string",
          ) ||
          typeof value["truncated"] !== "boolean"
        )
          throw new Error("Pickup dashboard is unreadable. Refresh records.");
        if (
          value["orders"].length > 200 ||
          !value["orders"].every(
            (order: unknown) =>
              record(order) &&
              typeof order["stockLocationKey"] === "string" &&
              typeof order["buyerAccessRevoked"] === "boolean",
          )
        )
          throw new Error("Pickup dashboard is unreadable. Refresh records.");
        dashboard = value as unknown as AdminPickupDashboard;
        for (const order of dashboard.orders) {
          order.lines = Array.isArray(order.lines) ? order.lines : [];
          order.customerFirstName =
            typeof order.customerFirstName === "string"
              ? order.customerFirstName
              : null;
        }
        resetEditor();
        content.replaceChildren();
        renderDashboard(dashboard);
      } else {
        if (
          typeof value["csrfToken"] !== "string" ||
          !value["csrfToken"] ||
          typeof value["enabled"] !== "boolean" ||
          !revision(value["settingsRevision"]) ||
          !value["orders"].every(
            (order: unknown) =>
              record(order) &&
              typeof order["canSchedule"] === "boolean" &&
              (order["instructions"] === null ||
                typeof order["instructions"] === "string"),
          )
        )
          throw new Error(
            liveCheckout
              ? "Checkout status could not be verified. Refresh status."
              : "Test checkout status could not be verified. Refresh status.",
          );
        csrf = value["csrfToken"];
        content.replaceChildren();
        renderCustomer(value as unknown as CustomerPickupContext);
      }
      if (writer.frozen) {
        lock();
        feedback(
          "Current server records reloaded. The earlier request's outcome is still unknown. Retry the exact request to resolve it; do not make a replacement request.",
          true,
        );
      } else
        feedback(
          after ||
            (admin
              ? ""
              : "Current server records loaded. Availability is not a reservation."),
        );
      return true;
    } catch (error) {
      // Old choices must not remain actionable after a failed authoritative read.
      lock();
      feedback(
        `${error instanceof Error ? error.message : "Pickup records are unavailable."} Existing bookings have not been assumed changed.`,
        true,
      );
      if (admin && !content.children.length) {
        const unavailable = notice(
          "Pickup records could not be verified, so nothing is shown. Unknown is not empty.",
          "warn",
        );
        unavailable.dataset["pickupUnavailable"] = "true";
        unavailable.append(
          button(
            "Retry",
            () => {
              void load();
            },
            true,
          ),
        );
        content.append(unavailable);
      }
      return false;
    } finally {
      reading = false;
      refresh.disabled = false;
    }
  }
  async function mutate(
    path: string,
    payload: Record<string, unknown>,
    resourceKey: string,
    exactRetry = false,
  ) {
    if (pending || reading) return;
    const frozen = exactRetry ? writer.frozen : null;
    if (frozen) {
      path = frozen.path;
      payload = JSON.parse(frozen.body) as Record<string, unknown>;
      resourceKey = frozen.resourceKey;
    }
    pending = true;
    refresh.disabled = true;
    retry.disabled = true;
    lock();
    feedback(
      exactRetry
        ? "Retrying the exact frozen request…"
        : "Saving a frozen request. Keep this page open…",
    );
    let result: WriteResult;
    try {
      result = exactRetry
        ? await writer.retry(csrf)
        : await writer.send(path, payload, resourceKey, csrf);
    } catch (error) {
      pending = false;
      refresh.disabled = false;
      retry.disabled = false;
      unlock();
      feedback(
        error instanceof Error
          ? error.message
          : "The request could not be prepared.",
        true,
      );
      return;
    }
    pending = false;
    refresh.disabled = false;
    retry.disabled = false;
    if (result.kind === "uncertain" || result.kind === "blocked") {
      retry.hidden = !writer.frozen;
      feedback(
        "The outcome is unknown. The server may have saved this request. Edits are locked; use Retry exact request to send the same operation and bytes. Refresh records to inspect current truth. Reloading this page loses this in-memory retry, not the server's records.",
        true,
      );
      return;
    }
    retry.hidden = true;
    if (result.kind === "rejected") {
      if (
        result.error.code === "PICKUP_IMPACT_REVIEW_REQUIRED" &&
        validImpact(result.error.impact)
      ) {
        renderImpact(path, payload, resourceKey, result.error.impact);
        feedback(
          "Nothing was written. Review every affected appointment before explicitly acknowledging this exact site change.",
          true,
        );
        return;
      }
      clearReview();
      unlock();
      if (siteEditorForm && path.includes("/sites")) {
        feedback(
          `${result.error.message} Nothing was written. Your site form is retained. Refresh records before retrying stale revisions.`,
          true,
        );
      } else {
        const reloaded = await load();
        feedback(
          `${result.error.message} Nothing was written. ${
            reloaded
              ? "Review refreshed choices"
              : "Current records could not be reloaded; refresh records before choosing again"
          }; no replacement was booked.`,
          true,
        );
      }
      return;
    }
    // A replay can predate later edits: never replace authoritative UI with its receipt.
    clearReview();
    unlock();
    await load("Saved. Current server records reloaded.");
  }
  retry.addEventListener("click", () => {
    void mutate("", {}, "", true);
  });
  refresh.addEventListener("click", () => {
    void load(admin ? "Records refreshed." : "");
  });
  const search = root.querySelector<HTMLInputElement>("[data-pickup-search]");
  if (search) search.value = deskQuery;
  search?.addEventListener("input", () => {
    deskQuery = search.value;
    const params = new URLSearchParams(location.search);
    if (deskQuery.trim()) params.set("q", deskQuery.trim());
    else params.delete("q");
    const next = params.toString();
    history.replaceState(
      history.state,
      "",
      `${location.pathname}${next ? `?${next}` : ""}${location.hash}`,
    );
    deskRefilter?.();
  });
  // Chip clicks push history entries; the back button restores the matching filter.
  if (admin && !locationsView)
    window.addEventListener("popstate", () => {
      deskQuery = (new URLSearchParams(location.search).get("q") ?? "").slice(
        0,
        80,
      );
      if (search) search.value = deskQuery;
      deskFilter = parseDeskFilter(location.search, [
        "today",
        ...deskGroups.map((group) => group.key),
      ]);
      deskRefilter?.();
    });

  function confirmAction(
    parent: HTMLElement,
    title: string,
    description: string,
    confirmLabel: string,
    action: () => void,
  ) {
    if (writer.frozen || pending || reading || reviewPanel) return;
    parent.querySelector("[data-pickup-confirm]")?.remove();
    const panel = el("section", "", "pickup-notice");
    panel.dataset["pickupConfirm"] = "true";
    panel.append(el("h4", title), el("p", description));
    const actions = el("div", "", "pickup-actions");
    actions.append(
      button(confirmLabel, () => {
        panel.remove();
        action();
      }),
      button("Cancel", () => panel.remove(), true),
    );
    panel.append(actions);
    parent.append(panel);
    actions.querySelector("button")?.focus();
  }

  // Operator actions use the shared modal confirmation; the buyer page keeps its inline one.
  function confirmOperator(
    title: string,
    message: string,
    confirmLabel: string,
    action: () => void,
    danger = false,
  ) {
    if (writer.frozen || pending || reading || reviewPanel) return;
    void confirmDialog({
      title,
      message,
      confirmLabel,
      tone: danger ? "danger" : "default",
      returnFocus: document.activeElement as HTMLElement | null,
    }).then((approved) => {
      if (approved && !writer.frozen && !pending && !reading && !reviewPanel)
        action();
    });
  }

  function renderCustomer(context: CustomerPickupContext) {
    if (!context.enabled)
      content.append(
        el(
          "p",
          "Customer scheduling is disabled or not yet configured. Existing paid orders and appointments remain. You can still request pickup help.",
          "pickup-notice",
        ),
      );
    if (!context.orders.length)
      content.append(
        el(
          "section",
          liveCheckout
            ? "No accessible orders were found in this browser. Use the same browser as checkout, refresh after checkout finishes, or contact the shop directly. Older, expired or revoked access cannot be recovered with a public order number."
            : "No accessible test orders were found in this browser. Use the same browser as checkout, refresh after checkout finishes, or contact the shop directly. Older, expired or revoked access cannot be recovered with a public order number.",
          "pickup-card",
        ),
      );
    for (const order of context.orders)
      content.append(renderOrder(order, context.enabled));
  }
  function renderOrder(order: CustomerPickupOrder, enabled: boolean) {
    const card = el("article", "", "pickup-card");
    card.append(
      el("p", order.state.replaceAll("_", " "), "pickup-badge"),
      el(
        "h3",
        order.state === "paid"
          ? "Your pickup"
          : order.state === "picked_up"
            ? "Pickup complete"
            : liveCheckout
              ? "Order status"
              : "Test checkout status",
      ),
      el("p", `Order ${order.id}`, "pickup-order-id"),
    );
    const booking = order.booking;
    if (booking) {
      const receipt = el("section", "", "pickup-receipt");
      receipt.append(
        el(
          "h4",
          booking.status === "needs_review"
            ? "Appointment needs operator review"
            : order.state === "picked_up"
              ? "Completed pickup"
              : "Current appointment",
        ),
        el("p", booking.siteLabel),
        el(
          "p",
          `${pickupTime(booking.startsAt, booking.timezone)} – ${pickupTime(booking.endsAt, booking.timezone)}`,
        ),
        el("p", `Timezone: ${booking.timezone}`, "pickup-muted"),
      );
      if (booking.status === "needs_review")
        receipt.append(
          el(
            "p",
            "Do not treat this as a confirmed arrival time. Contact the shop or request help. Appointments have not been automatically cancelled or customers notified.",
          ),
        );
      else if (order.state === "paid" && booking.status === "scheduled") {
        receipt.append(
          el(
            "p",
            "This appointment does not mean your order has been collected.",
          ),
        );
        if (order.instructions)
          receipt.append(el("p", order.instructions, "pickup-instructions"));
      }
      card.append(receipt);
    }
    if (order.state === "picked_up")
      card.append(
        el("p", "Physical pickup has been recorded by the shop. Thank you."),
      );
    else if (order.state !== "paid")
      card.append(
        el(
          "p",
          order.state === "creating" || order.state === "open"
            ? liveCheckout
              ? "Payment is not confirmed. Refresh status after checkout finishes. Returning here does not mark your order paid."
              : "Payment is not confirmed. Refresh status after test checkout finishes. Returning here does not mark your order paid."
            : "This order is not currently eligible for scheduling. Contact the shop if you need help.",
        ),
      );
    if (order.helpRequested)
      card.append(
        el(
          "p",
          "Pickup help requested. The shop's pickup queue has been updated. No time, email or notification is promised.",
        ),
      );
    if (order.state === "paid") {
      if (enabled && order.canSchedule && order.sites.length)
        card.append(bookingForm(order));
      else
        card.append(
          el(
            "p",
            order.sites.length
              ? "Online scheduling is unavailable or the rescheduling cutoff has passed. Your paid order and current appointment remain. Request help to arrange a time."
              : "No pickup location is currently configured for this order. Your paid order remains. Request help to arrange collection.",
          ),
        );
      if (!order.helpRequested) {
        card.append(
          button(
            "Request pickup help",
            () =>
              confirmAction(
                card,
                "Ask the pickup desk for help",
                "This records a durable pickup help request for this paid order. It does not book, cancel, refund or send a message.",
                "Confirm help request",
                () => {
                  void mutate(
                    `${base}/help`,
                    {
                      operationId: crypto.randomUUID(),
                      orderId: order.id,
                      expectedOrderRevision: order.revision,
                      expectedBookingRevision: order.booking?.revision ?? null,
                    },
                    order.id,
                  );
                },
              ),
            true,
          ),
        );
      }
    }
    return card;
  }

  function stockName(key: string) {
    return (
      dashboard?.stockLocations.find((location) => location.key === key)
        ?.label ?? key
    );
  }

  function renderDeskRow(order: OperatorPickupOrder, status: DeskStatus) {
    const row = el("article", "", "pickup-row");
    row.id = `order-${order.id}`;
    row.dataset["pickupOrder"] = order.id;
    row.dataset["pickupGroup"] = status.group;
    const shortId = shortOrderId(order.id);
    row.dataset["pickupSearch"] = searchText(order, shortId);
    if (isToday(order)) row.dataset["pickupToday"] = "true";
    const open = el("a", "", "pickup-row-link");
    open.href = `/inventory/orders/${encodeURIComponent(order.id)}`;
    const when = el("span", "", "pickup-row-when");
    if (order.booking) {
      const time = el("time", appointmentWindow(order.booking));
      time.dateTime = order.booking.startsAt;
      when.append(time, el("span", order.booking.siteLabel, "pickup-row-site"));
    } else when.append(el("span", "No time booked", "pickup-row-time-empty"));
    const who = el("span", "", "pickup-row-who");
    who.append(
      el("strong", customerLabel(order)),
      el("span", itemsSummary(order.lines), "pickup-row-items"),
      el("span", shortId, "pickup-row-id"),
    );
    const badge = statusBadge(status.label, status.tone, status.icon);
    const go = el("span", "", "pickup-row-open");
    const chevron = el("span", "›", "pickup-row-chevron");
    chevron.setAttribute("aria-hidden", "true");
    go.append(el("span", "Open order", "pickup-row-open-label"), chevron);
    open.append(when, who, badge, go);
    const more = el("details", "", "pickup-row-more");
    more.dataset["pickupManage"] = "true";
    more.append(
      el(
        "summary",
        order.state === "paid"
          ? order.booking
            ? "Reschedule"
            : "Arrange a time"
          : "Buyer access",
      ),
    );
    const panel = el("div", "", "pickup-row-panel");
    more.append(panel);
    let built = false;
    more.addEventListener("toggle", () => {
      if (!more.open || built) return;
      built = true;
      buildDeskPanel(panel, order);
      if (writer.frozen || pending || reading) lock();
    });
    row.append(open, more);
    return row;
  }

  function buildDeskPanel(panel: HTMLElement, order: OperatorPickupOrder) {
    const booking = order.booking;
    if (booking?.status === "needs_review")
      panel.append(
        notice(
          "This time needs review. The customer has not been told it may change.",
          "warn",
        ),
      );
    else if (order.helpRequested)
      panel.append(
        el(
          "p",
          "The customer asked for help with pickup. Nothing has been promised.",
          "pickup-muted",
        ),
      );
    if (order.state === "paid") {
      panel.append(
        el(
          "p",
          `Stock comes from ${stockName(order.stockLocationKey)}.`,
          "pickup-muted",
        ),
      );
      if (order.sites.length) panel.append(bookingForm(order));
      else
        panel.append(
          el(
            "p",
            "No pickup point serves this order yet. Add one in Locations & pickup.",
          ),
        );
    }
    const danger = el("section", "", "pickup-access");
    danger.append(el("h4", "Buyer access"));
    if (order.buyerAccessRevoked)
      danger.append(
        el(
          "p",
          "Buyer browser access was revoked. Payment and booking are unchanged.",
        ),
      );
    else
      danger.append(
        el(
          "p",
          "Revoking stops the buyer's original browser from opening this order. Payment and booking are unchanged. This cannot be undone here.",
          "pickup-muted",
        ),
        button(
          "Revoke buyer access",
          () =>
            confirmOperator(
              "Revoke buyer access?",
              "This order will no longer open in the buyer's original browser. It cannot be undone here. Payment and appointments are not cancelled.",
              "Confirm access revocation",
              () => {
                void mutate(
                  `${base}/access`,
                  {
                    operationId: crypto.randomUUID(),
                    orderId: order.id,
                    expectedOrderRevision: order.revision,
                  },
                  order.id,
                );
              },
              true,
            ),
          "danger",
        ),
      );
    panel.append(danger);
  }

  function bookingForm(order: Order) {
    const form = el("form");
    const group = el("fieldset");
    group.append(
      el(
        "legend",
        order.booking
          ? "Arrange a replacement appointment"
          : "Choose a pickup time",
      ),
    );
    if (order.booking)
      group.append(
        el(
          "p",
          admin
            ? "The current time stays until a new one is booked. Availability is not a reservation."
            : "Your current appointment remains until a new booking succeeds. Availability is not a reservation.",
          "pickup-muted",
        ),
      );
    if (admin)
      group.append(
        el(
          "p",
          "You can book paid orders even when customer scheduling is off. Only times the server returns are offered.",
          "pickup-muted",
        ),
      );
    const site = el("select");
    site.required = true;
    site.append(option("", "Choose a pickup point"));
    for (const item of order.sites)
      site.append(
        option(
          item.key,
          `${item.label}${item.area ? ` · ${item.area}` : ""} (${item.timezone})`,
        ),
      );
    const date = textInput("date");
    date.required = true;
    date.disabled = true;
    const grid = el("div", "", "pickup-grid");
    grid.append(
      field("Pickup location", site),
      field("Pickup date (location timezone)", date),
    );
    const navigation = el("div", "", "pickup-actions");
    const results = el("div");
    const zoneNote = el("p", "", "pickup-muted");
    let available: PickupAvailability | null = null;
    let requestId = 0;
    let finding = false;
    const navButtons: HTMLButtonElement[] = [];
    function invalidate() {
      requestId++;
      available = null;
      results.replaceChildren();
      finding = false;
      find.disabled = !site.value;
      updateNavigation();
    }
    function selectedSite() {
      return order.sites.find((item) => item.key === site.value);
    }
    function updateNavigation() {
      const chosen = selectedSite();
      for (let index = 0; index < navButtons.length; index++) {
        const delta = [-7, -1, 1, 7][index]!;
        const next = date.value ? shiftDate(date.value, delta) : "";
        navButtons[index]!.disabled =
          !chosen || !next || next < date.min || next > date.max;
      }
    }
    for (const [label, delta] of [
      ["Previous week", -7],
      ["Previous day", -1],
      ["Next day", 1],
      ["Next week", 7],
    ] as const) {
      const node = button(
        label,
        () => {
          date.value = shiftDate(date.value, delta);
          invalidate();
        },
        true,
      );
      node.disabled = true;
      navButtons.push(node);
      navigation.append(node);
    }
    site.addEventListener("change", () => {
      const chosen = selectedSite();
      date.disabled = !chosen;
      date.min = chosen ? siteDate(chosen.timezone) : "";
      date.max = chosen ? shiftDate(date.min, 27) : "";
      date.value = date.min;
      zoneNote.textContent = chosen
        ? `Pickup dates and times use ${chosen.timezone}, not your device timezone.`
        : "";
      invalidate();
    });
    date.addEventListener("change", invalidate);
    const find = button(
      "Find available times",
      () => {
        void findTimes();
      },
      true,
    );
    find.disabled = true;
    async function findTimes() {
      if (
        finding ||
        pending ||
        reading ||
        writer.frozen ||
        !site.reportValidity() ||
        !date.reportValidity()
      )
        return;
      const chosen = selectedSite();
      if (!chosen || date.value < date.min || date.value > date.max) return;
      finding = true;
      const id = ++requestId;
      const requestedDate = date.value;
      available = null;
      results.replaceChildren(el("p", "Loading real server availability…"));
      find.disabled = true;
      try {
        const query = new URLSearchParams({
          orderId: order.id,
          siteKey: chosen.key,
          from: requestedDate,
          days: "1",
        });
        const value = await pickupRead(`${base}/availability?${query}`);
        if (id !== requestId || writer.frozen || pending || !form.isConnected)
          return;
        if (
          !isAvailability(value, chosen.key) ||
          value.slots.some((slot) => slot.date !== requestedDate)
        )
          throw new Error(
            "Availability could not be verified. Refresh choices.",
          );
        if (value.site.timezone !== chosen.timezone)
          throw new Error(
            "The pickup point's timezone changed. Refresh records before choosing a date.",
          );
        available = value;
        results.replaceChildren();
        if (!value.slots.length) {
          results.append(
            el(
              "p",
              "No times were returned for this date. Try another date or request pickup help. Your paid order and any existing appointment remain.",
            ),
          );
          return;
        }
        const times = el("select");
        times.required = true;
        times.append(option("", "Choose a returned time"));
        for (const slot of value.slots)
          times.append(
            option(
              slot.id,
              `${pickupTime(slot.startsAt, value.site.timezone)} – ${pickupTime(slot.endsAt, value.site.timezone)}`,
            ),
          );
        const confirm = checkbox("I confirm this pickup time");
        confirm.input.required = true;
        const submit = el(
          "button",
          order.booking ? "Confirm reschedule" : "Confirm pickup",
        );
        submit.type = "submit";
        results.append(
          field("Available time", times),
          confirm.wrapper,
          el(
            "p",
            `All times use ${value.site.timezone}, with UTC offsets shown to distinguish daylight-saving times. Only confirmation reserves a slot.`,
            "pickup-muted",
          ),
          submit,
        );
        form.onsubmit = (event) => {
          event.preventDefault();
          if (!available || available !== value || !form.reportValidity())
            return;
          const slot = available.slots.find((item) => item.id === times.value);
          if (!slot) return;
          void mutate(
            `${base}/booking`,
            {
              operationId: crypto.randomUUID(),
              orderId: order.id,
              siteKey: available.site.key,
              date: slot.date,
              slotId: slot.id,
              expectedOrderRevision: available.orderRevision,
              expectedSiteRevision: available.site.revision,
              expectedSettingsRevision: available.settingsRevision,
              expectedBookingRevision: available.bookingRevision,
            },
            order.id,
          );
        };
      } catch (error) {
        if (id === requestId)
          results.replaceChildren(
            el(
              "p",
              `${error instanceof Error ? error.message : "Availability is unavailable."} No appointment was changed. Refresh records before choosing again.`,
            ),
          );
      } finally {
        if (id === requestId) {
          finding = false;
          find.disabled = pending || Boolean(writer.frozen) || !site.value;
        }
      }
    }
    form.addEventListener("submit", (event) => event.preventDefault());
    group.append(grid, zoneNote, navigation, find, results);
    form.append(group);
    return form;
  }

  function deskUrlSearch(filter: string) {
    const params = new URLSearchParams(
      filter === "all" ? "" : deskFilterHref(filter).slice(1),
    );
    if (deskQuery.trim()) params.set("q", deskQuery.trim());
    const text = params.toString();
    return text ? `?${text}` : "";
  }
  function renderDashboard(value: AdminPickupDashboard) {
    if (locationsView) {
      renderLocationDetails(value);
      return;
    }
    content.append(renderSchedulingStatus(value));
    if (value.truncated)
      content.append(
        notice(
          `Showing the first ${value.orders.length} pickup records, most urgent first. More exist than this page lists. Use the filters to focus, or find a specific order in Online orders.`,
          "warn",
        ),
      );
    if (!value.orders.length) {
      content.append(
        el(
          "p",
          "No pickup orders in this queue. Paid orders appear here until their pickup is recorded.",
          "pickup-card",
        ),
      );
      return;
    }
    const buckets = new Map<DeskGroupKey, OperatorPickupOrder[]>(
      deskGroups.map((group) => [group.key, []]),
    );
    const statuses = new Map<string, DeskStatus>();
    for (const order of value.orders) {
      const status = classifyOrder(order);
      statuses.set(order.id, status);
      buckets.get(status.group)!.push(order);
    }
    const rows = new Map<DeskGroupKey, HTMLElement[]>();
    for (const group of deskGroups)
      rows.set(
        group.key,
        sortDeskOrders(group.key, buckets.get(group.key)!).map((order) =>
          renderDeskRow(order, statuses.get(order.id)!),
        ),
      );
    const todayCount = value.orders.filter((order) => isToday(order)).length;
    const hashed = value.orders.some(
      (order) => `#order-${order.id}` === location.hash,
    );
    if (
      hashed ||
      (deskFilter === "today" && !todayCount) ||
      (deskFilter !== "all" &&
        deskFilter !== "today" &&
        !rows.get(deskFilter as DeskGroupKey)?.length)
    )
      deskFilter = "all";
    const chips = el("nav", "", "inventory-chips is-scrollable pickup-chips");
    chips.setAttribute("aria-label", "Filter pickup records");
    chips.id = "pickup-records";
    const sections = new Map<string, HTMLElement>();
    const chipLinks = new Map<string, HTMLAnchorElement>();
    const none = el(
      "p",
      "No pickup records match.",
      "pickup-card pickup-no-match",
    );
    none.hidden = true;
    function applyFilter() {
      for (const [key, chip] of chipLinks) {
        if (key === deskFilter) chip.setAttribute("aria-current", "true");
        else chip.removeAttribute("aria-current");
      }
      const query = deskQuery.trim().toLowerCase();
      let shown = 0;
      for (const group of deskGroups) {
        const section = sections.get(group.key);
        if (!section) continue;
        const inGroup =
          deskFilter === "all" ||
          deskFilter === "today" ||
          deskFilter === group.key;
        let visible = 0;
        for (const row of rows.get(group.key)!) {
          const match =
            inGroup &&
            (deskFilter !== "today" || row.dataset["pickupToday"] === "true") &&
            (!query || (row.dataset["pickupSearch"] ?? "").includes(query));
          row.hidden = !match;
          if (match) visible++;
        }
        section.hidden = visible === 0;
        const count = section.querySelector<HTMLElement>(".pickup-count");
        if (count) count.textContent = String(visible);
        shown += visible;
      }
      none.hidden = shown > 0;
    }
    deskRefilter = applyFilter;
    const chipSpecs: [string, string, number][] = [
      ["all", "All", value.orders.length],
    ];
    if (todayCount) chipSpecs.push(["today", "Today", todayCount]);
    for (const group of deskGroups)
      if (group.key !== "other" || rows.get(group.key)!.length)
        chipSpecs.push([group.key, group.chip, rows.get(group.key)!.length]);
    for (const [key, label, count] of chipSpecs) {
      const chip = link(`${label} (${count})`, deskFilterHref(key));
      chip.dataset["pickupFilter"] = key;
      chip.addEventListener("click", (event) => {
        // Modified clicks keep the browser's default (new tab, new window, download).
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey
        )
          return;
        event.preventDefault();
        if (deskFilter === key) return;
        deskFilter = key;
        history.pushState(
          { pickupFilter: key },
          "",
          `${location.pathname}${deskUrlSearch(key)}`,
        );
        applyFilter();
      });
      chipLinks.set(key, chip);
      chips.append(chip);
    }
    content.append(chips);
    for (const group of deskGroups) {
      const records = rows.get(group.key)!;
      if (group.key === "other" && !records.length) continue;
      const section = el(
        "section",
        "",
        "inventory-page-card pickup-desk-group",
      );
      section.setAttribute("aria-label", group.title);
      section.dataset["pickupGroup"] = group.key;
      const heading = el("header", "", "pickup-desk-heading");
      heading.append(
        el("h3", group.title),
        el("span", String(records.length), "pickup-count"),
        el("p", group.description, "pickup-muted"),
      );
      section.append(heading, wrapRows(records));
      sections.set(group.key, section);
      content.append(section);
    }
    content.append(none);
    applyFilter();
    if (hashed)
      requestAnimationFrame(() =>
        document
          .getElementById(location.hash.slice(1))
          ?.scrollIntoView({ block: "center" }),
      );
  }
  function wrapRows(records: HTMLElement[]) {
    const list = el("div", "", "pickup-rows");
    list.append(...records);
    return list;
  }
  function renderSchedulingStatus(value: AdminPickupDashboard) {
    const settings = el(
      "section",
      "",
      "inventory-page-card pickup-status-card",
    );
    settings.id = "pickup-scheduling-settings";
    settings.setAttribute("aria-label", "Online scheduling");
    const header = el("header", "", "pickup-status-heading");
    const badge = statusBadge(
      value.settings.enabled ? "On" : "Off",
      value.settings.enabled ? "ok" : "neutral",
      value.settings.enabled ? "check" : "minus",
    );
    header.append(el("h2", "Online scheduling"), badge);
    const activeSites = value.sites.filter((site) => site.active).length;
    settings.append(
      header,
      el(
        "p",
        value.sites.length
          ? `${activeSites} active pickup ${activeSites === 1 ? "point" : "points"}. Turning scheduling off keeps existing appointments.`
          : "No pickup point yet. Add one, map stock locations and set hours before turning scheduling on.",
        "pickup-muted",
      ),
    );
    const actions = el("div", "", "pickup-actions");
    actions.append(
      button(
        value.settings.enabled ? "Disable scheduling" : "Enable scheduling",
        () =>
          confirmOperator(
            value.settings.enabled
              ? "Disable online scheduling?"
              : "Enable online scheduling?",
            value.settings.enabled
              ? "Customers will no longer be able to book or reschedule online. Existing appointments are kept, and you can still arrange times for paid orders."
              : "Customers will be able to book and reschedule online. The server checks that an active pickup point with hours is set before turning this on.",
            value.settings.enabled ? "Confirm disable" : "Confirm enable",
            () => {
              void mutate(
                `${base}/settings`,
                {
                  operationId: crypto.randomUUID(),
                  expectedRevision: value.settings.revision,
                  enabled: !value.settings.enabled,
                },
                "pickup-settings",
              );
            },
            value.settings.enabled,
          ),
        "secondary",
      ),
      link("Locations & pickup", "/inventory/locations"),
    );
    settings.append(actions);
    return settings;
  }
  function renderLocationDetails(value: AdminPickupDashboard) {
    const sites = el("section", "", "pickup-card");
    const filter = el("select");
    filter.setAttribute("aria-label", "Inventory location");
    filter.append(option("", "All inventory locations"));
    for (const stock of value.stockLocations)
      filter.append(option(stock.key, stock.label));
    if (
      selectedStock &&
      !value.stockLocations.some((stock) => stock.key === selectedStock)
    ) {
      if (fixedLocation) {
        content.append(
          notice(
            "This location could not be verified. Refresh the location record before changing pickup details.",
            "warn",
          ),
        );
        return;
      }
      selectedStock = "";
    }
    filter.value = selectedStock;
    filter.disabled = fixedLocation;
    filter.addEventListener("change", () => {
      if (pending || reading || writer.frozen || reviewPanel) return;
      if (
        siteEditorForm &&
        !window.confirm(
          "Discard this pickup editor and choose another inventory location?",
        )
      ) {
        filter.value = selectedStock;
        return;
      }
      selectedStock = filter.value;
      resetEditor();
      content.replaceChildren();
      renderLocationDetails(value);
      content
        .querySelector<HTMLSelectElement>("select")
        ?.focus({ preventScroll: true });
    });
    const add = button("Add pickup point", () => openSiteEditor());
    add.disabled = value.sites.length >= 50;
    const heading = el("div", "", "pickup-card-heading");
    heading.append(el("h3", "Customer pickup points"), add);
    if (value.stockLocations.length > 1 || fixedLocation)
      sites.append(field("Inventory location", filter));
    sites.append(heading);
    const related = value.sites.filter(
      (site) =>
        !selectedStock || site.stockLocationKeys.includes(selectedStock),
    );
    if (!related.length)
      sites.append(
        el(
          "p",
          selectedStock
            ? "No pickup details added for this inventory location yet."
            : "No pickup points configured.",
          "pickup-empty",
        ),
      );
    for (const site of related) {
      const detail = el("details", "", "pickup-point");
      detail.open = related.length === 1;
      const summary = el("summary");
      summary.append(
        el("span", site.label, "pickup-point-name"),
        site.active
          ? statusBadge("Active", "ok", "check")
          : statusBadge("Inactive", "neutral", "minus"),
        el("span", site.timezone, "pickup-point-zone"),
      );
      const facts = el("dl", "", "pickup-point-facts");
      const fact = (label: string, ...values: (string | HTMLElement)[]) => {
        const row = el("div");
        const term = el("dt", label);
        const description = el("dd");
        description.append(...values);
        row.append(term, description);
        facts.append(row);
      };
      fact("Pickup area", site.area || "Not set");
      fact(
        "Supplied from",
        site.stockLocationKeys
          .map(
            (key) =>
              value.stockLocations.find((location) => location.key === key)
                ?.label ?? key,
          )
          .join(", ") || "No inventory location",
      );
      const hours = el("ul", "", "pickup-point-hours");
      for (const line of summarizeWeek(site.weekly)) {
        const item = el("li");
        item.append(el("span", line.days), el("span", line.hours));
        hours.append(item);
      }
      fact("Hours", hours);
      for (const row of describePolicy(site)) fact(row.label, row.value);
      const dates = Object.entries(site.exceptions).sort(([a], [b]) =>
        a.localeCompare(b),
      );
      fact(
        "Dated exceptions",
        dates.length
          ? dates
              .map(([date, windows]) => `${date}: ${windowsLabel(windows)}`)
              .join("; ")
          : "None",
      );
      const edit = button(
        "Edit",
        () => {
          void editSite(site.key);
        },
        true,
      );
      edit.setAttribute("aria-label", `Edit ${site.label}`);
      const actions = el("div", "", "pickup-point-actions");
      actions.append(edit);
      detail.append(summary, facts, actions);
      sites.append(detail);
    }
    content.append(sites);
  }
  async function editSite(key: string) {
    if (pending || reading || writer.frozen || reviewPanel) return;
    const generation = ++siteEditGeneration;
    try {
      const value = await pickupRead(
        `${base}/sites/${encodeURIComponent(key)}`,
      );
      if (generation !== siteEditGeneration) return;
      if (
        !record(value) ||
        !isConfiguredSite(value["site"]) ||
        value["site"].key !== key
      )
        throw new Error("The current pickup point could not be verified.");
      if (!pending && !reading && !writer.frozen && !reviewPanel)
        openSiteEditor(value["site"]);
    } catch (error) {
      if (
        generation !== siteEditGeneration ||
        pending ||
        reading ||
        writer.frozen ||
        reviewPanel
      )
        return;
      feedback(
        error instanceof Error ? error.message : "Pickup point unavailable.",
        true,
      );
    }
  }
  function openSiteEditor(site?: PickupSite) {
    if (pending || reading || writer.frozen || reviewPanel || !dashboard)
      return;
    resetEditor();
    const section = el("section", "", "pickup-card");
    siteEditor = section;
    section.append(
      el("h3", site ? `Edit ${site.label}` : "New pickup point"),
      el(
        "p",
        "Use approved operational details only. New points start inactive with no hours or policy defaults. Private instructions are returned to eligible confirmed paid appointments, not published as public hours.",
      ),
    );
    const form = el("form");
    siteEditorForm = form;
    const group = el("fieldset");
    const grid = el("div", "", "pickup-grid");
    const controls = new Map<
      string,
      HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
    >();
    function addText(
      key: keyof PickupSiteFields,
      label: string,
      required = true,
      maxLength = 160,
    ) {
      const input = textInput("text", String(site?.[key] ?? ""));
      input.required = required;
      input.maxLength = maxLength;
      controls.set(key, input);
      grid.append(field(label, input));
      return input;
    }
    const key = addText("key", "Immutable point key");
    key.readOnly = Boolean(site);
    key.pattern = "[a-z0-9][a-z0-9_-]*";
    key.maxLength = 80;
    addText("label", "Public point name");
    addText("area", "Public area (optional)", false);
    addText("timezone", "IANA timezone");
    const instructions = el("textarea");
    instructions.value = site?.privateInstructions ?? "";
    instructions.maxLength = 2000;
    instructions.rows = 3;
    controls.set("privateInstructions", instructions);
    const privateLabel = field(
      "Private arrival instructions (optional)",
      instructions,
    );
    privateLabel.className = "pickup-wide";
    grid.append(privateLabel);
    const active = checkbox("Active pickup point");
    active.input.checked = site?.active ?? false;
    grid.append(active.wrapper);
    const mappings = el("fieldset");
    mappings.className = "pickup-wide";
    mappings.append(
      el(
        "legend",
        "Approved fulfillment-stock locations (choose at least one)",
      ),
    );
    const locationInputs = dashboard.stockLocations.map((location) => {
      const check = checkbox(`${location.label} (${location.key})`);
      check.input.checked = site
        ? site.stockLocationKeys.includes(location.key)
        : location.key === selectedStock;
      mappings.append(check.wrapper);
      return { key: location.key, input: check.input };
    });
    if (!locationInputs.length)
      mappings.append(
        el(
          "p",
          "Create a physical stock location in Inventory → Locations before configuring a pickup point.",
        ),
      );
    grid.append(mappings);
    const slots = el("select");
    slots.required = true;
    slots.append(
      option("", "Choose explicitly"),
      ...[15, 30, 60].map((number) => option(String(number), String(number))),
    );
    slots.value = String(site?.slotMinutes ?? "");
    controls.set("slotMinutes", slots);
    grid.append(field("Slot length (minutes)", slots));
    for (const [name, label, min, max] of [
      ["capacity", "Capacity per slot", 1, 20],
      ["noticeHours", "Minimum notice (hours)", 0, 168],
      ["horizonDays", "Booking horizon (days)", 1, 28],
      ["rescheduleCutoffHours", "Customer reschedule cutoff (hours)", 0, 168],
      ["travelBufferMinutes", "Cross-point travel buffer (minutes)", 0, 240],
    ] as const) {
      const input = textInput("number", site ? String(site[name]) : "");
      input.required = true;
      input.min = String(min);
      input.max = String(max);
      input.step = "1";
      controls.set(name, input);
      grid.append(field(label, input));
    }
    group.append(
      grid,
      el("h4", "Weekly collection windows"),
      el(
        "p",
        "A day without windows is closed. Use local wall-clock times in the point's IANA timezone; at most four non-overlapping windows per day.",
        "pickup-muted",
      ),
    );
    const weekly: { read: () => PickupWindow[] }[] = [];
    for (let day = 0; day < 7; day++) {
      const windows = windowsEditor(
        weekdays[day]!,
        site?.weekly[day as keyof typeof site.weekly] ?? [],
      );
      weekly.push(windows);
      group.append(windows.node);
    }
    group.append(
      el("h4", "Dated closures & alternate windows"),
      el(
        "p",
        "A dated exception replaces that day's entire weekly schedule. Leave its windows empty to close the date. Removing an exception restores the weekly schedule.",
        "pickup-muted",
      ),
    );
    const dates = el("div");
    const exceptions: {
      node: HTMLElement;
      date: HTMLInputElement;
      windows: ReturnType<typeof windowsEditor>;
    }[] = [];
    function addException(date = "", windows: PickupWindow[] = []) {
      if (exceptions.length >= 128) return;
      const node = el("section", "", "pickup-day");
      const input = textInput("date", date);
      input.required = true;
      const editor = windowsEditor(
        date ? `${date} exception` : "New dated exception",
        windows,
      );
      input.addEventListener("change", () => {
        editor.setLabel(
          input.value ? `${input.value} exception` : "New dated exception",
        );
      });
      node.append(
        field("Exception date (point timezone)", input),
        editor.node,
        button(
          "Remove dated exception",
          () => {
            node.remove();
            exceptions.splice(
              exceptions.findIndex((entry) => entry.node === node),
              1,
            );
          },
          true,
        ),
      );
      exceptions.push({ node, date: input, windows: editor });
      dates.append(node);
    }
    for (const [date, windows] of Object.entries(site?.exceptions ?? {}))
      addException(date, windows);
    group.append(
      dates,
      button("Add closed date / alternate windows", () => addException(), true),
    );
    const submit = el("button", "Save pickup point");
    submit.type = "submit";
    const actions = el("div", "", "pickup-actions");
    actions.append(submit, button("Discard editor", resetEditor, true));
    group.append(actions);
    form.append(group);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (pending || reading || writer.frozen || !form.reportValidity()) return;
      try {
        const selected = locationInputs
          .filter((location) => location.input.checked)
          .map((location) => location.key);
        if (!selected.length)
          throw new Error(
            "Select at least one approved fulfillment-stock location.",
          );
        if (selected.length > 20)
          throw new Error("Select at most 20 stock locations.");
        const zone = controls.get("timezone")!.value.trim();
        if (/^[+-]/.test(zone))
          throw new Error("Use an IANA timezone, not a fixed offset.");
        siteDate(zone);
        const overrides: Record<string, PickupWindow[]> = {};
        for (const exception of exceptions) {
          const date = exception.date.value;
          if (Object.hasOwn(overrides, date))
            throw new Error("Use only one exception per date.");
          overrides[date] = exception.windows.read();
        }
        const values = Object.fromEntries(
          [...controls].map(([key, control]) => [key, control.value.trim()]),
        );
        const payload = {
          ...values,
          active: active.input.checked,
          stockLocationKeys: selected,
          slotMinutes: Number(values["slotMinutes"]),
          capacity: Number(values["capacity"]),
          noticeHours: Number(values["noticeHours"]),
          horizonDays: Number(values["horizonDays"]),
          rescheduleCutoffHours: Number(values["rescheduleCutoffHours"]),
          travelBufferMinutes: Number(values["travelBufferMinutes"]),
          weekly: Object.fromEntries(
            weekly.map((windows, day) => [day, windows.read()]),
          ),
          exceptions: overrides,
        };
        void mutate(
          site
            ? `${base}/sites/${encodeURIComponent(site.key)}`
            : `${base}/sites`,
          {
            operationId: crypto.randomUUID(),
            ...(site ? { expectedRevision: site.revision } : {}),
            site: payload,
          },
          site?.key ?? key.value.trim(),
        );
      } catch (error) {
        feedback(
          error instanceof Error ? error.message : "Review the point fields.",
          true,
        );
      }
    });
    section.append(form);
    content.append(section);
    section.scrollIntoView({ block: "start" });
    key.focus({ preventScroll: true });
  }
  function windowsEditor(label: string, initial: PickupWindow[]) {
    const node = el("section", "", "pickup-day");
    const heading = el("h4", label);
    node.append(heading);
    const list = el("div");
    const rows: {
      node: HTMLElement;
      start: HTMLInputElement;
      end: HTMLInputElement;
    }[] = [];
    const closed = el("p", "Closed — no windows.", "pickup-muted");
    function update() {
      closed.hidden = rows.length > 0;
      add.disabled = rows.length >= 4;
      rows.forEach((row, index) => {
        row.start.setAttribute(
          "aria-label",
          `${label} window ${index + 1} start`,
        );
        row.end.setAttribute("aria-label", `${label} window ${index + 1} end`);
        row.node
          .querySelector("button")!
          .setAttribute("aria-label", `${label} remove window ${index + 1}`);
      });
    }
    function addWindow(window?: PickupWindow) {
      if (rows.length >= 4) return;
      const row = el("div", "", "pickup-window");
      const start = textInput("time", window?.start ?? "");
      const end = textInput("time", window?.end ?? "");
      start.required = true;
      end.required = true;
      row.append(
        field("Start", start),
        field("End", end),
        button(
          "Remove window",
          () => {
            row.remove();
            rows.splice(
              rows.findIndex((item) => item.node === row),
              1,
            );
            update();
          },
          true,
        ),
      );
      rows.push({ node: row, start, end });
      list.append(row);
      update();
    }
    const add = button(
      `Add ${label.toLowerCase()} window`,
      () => addWindow(),
      true,
    );
    node.append(closed, list, add);
    for (const window of initial) addWindow(window);
    return {
      node,
      setLabel(next: string) {
        label = next;
        heading.textContent = next;
        add.textContent = `Add ${next.toLowerCase()} window`;
        update();
      },
      read() {
        const windows = rows
          .map((row) => ({ start: row.start.value, end: row.end.value }))
          .sort((a, b) => a.start.localeCompare(b.start));
        if (
          windows.some(
            (window, index) =>
              !window.start ||
              !window.end ||
              window.start >= window.end ||
              (index > 0 && windows[index - 1]!.end > window.start),
          )
        )
          throw new Error(
            `${label}: windows must end after their start and must not overlap.`,
          );
        return windows;
      },
    };
  }
  function renderImpact(
    path: string,
    payload: Record<string, unknown>,
    resourceKey: string,
    impact: PickupSiteImpact,
  ) {
    clearReview();
    // Clone before exposing acknowledgement controls: subsequent form edits cannot change the approved request.
    const frozen = JSON.stringify(payload);
    const panel = notice("", "warn");
    const body = panel.querySelector<HTMLElement>(".inventory-notice-body")!;
    reviewPanel = panel;
    body.append(
      el("h3", "Review affected appointments"),
      el(
        "p",
        "This exact site change has not been saved. The listed appointments will be retained and flagged for operator review where necessary. No cancellation or customer notification is implied.",
      ),
    );
    const list = el("ul");
    for (const affected of impact.bookings) {
      const item = el("li");
      item.append(
        link(
          affected.orderId,
          `/inventory/orders/${encodeURIComponent(affected.orderId)}`,
        ),
        el(
          "p",
          `${affected.siteLabel} · ${affected.startsAt} · booking ${affected.bookingId}`,
        ),
        el("p", affected.reasons.join("; ")),
      );
      list.append(item);
    }
    const acknowledge = checkbox("I reviewed every affected appointment");
    const accept = button("Acknowledge impact and save", () => {
      if (!acknowledge.input.checked) return;
      const exact = JSON.parse(frozen) as Record<string, unknown>;
      void mutate(
        path,
        { ...exact, operationId: crypto.randomUUID(), impactAck: impact.ack },
        resourceKey,
      );
    });
    accept.disabled = true;
    acknowledge.input.addEventListener("change", () => {
      accept.disabled = !acknowledge.input.checked;
    });
    body.append(
      list,
      acknowledge.wrapper,
      accept,
      button(
        "Cancel impact review",
        () => {
          clearReview();
          unlock();
          refresh.disabled = false;
          feedback(
            "Impact review cancelled. Nothing was written; the site form is retained.",
          );
        },
        true,
      ),
    );
    content.append(panel);
    panel.scrollIntoView({ block: "start" });
    acknowledge.input.focus({ preventScroll: true });
    refresh.disabled = true;
  }
  if (!admin && root.dataset["pickupSession"] === "none") {
    // No buyer session: explain calmly instead of firing a fetch that fails with a visible 401.
    status.dataset["tone"] = "normal";
    status.textContent = NO_BUYER_SESSION_MESSAGE;
    root
      .querySelector<HTMLElement>(".pickup-notice p")
      ?.setAttribute("hidden", "");
    return;
  }
  void load();
}

if (typeof document !== "undefined") {
  for (const root of document.querySelectorAll<HTMLElement>(
    "[data-pickup-mode]",
  ))
    initPickup(root);
}
