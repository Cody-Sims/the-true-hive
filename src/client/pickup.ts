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
import { orderReference } from "../domain/order-reference.ts";
import { slugifyKey } from "../domain/record-key.ts";
import { writeSelectedLocation } from "../components/pickup/location-query.ts";
import { confirmDialog } from "./confirm-dialog.ts";
import { hydrateLocalTimes } from "./local-time.ts";
import { describePolicy, summarizeWeek, windowsLabel } from "./pickup-hours.ts";
import type { StatusIcon } from "../components/admin/presentation.ts";
import type { DeskGroupKey, DeskStatus } from "./pickup-desk.ts";
import {
  PickupWriter,
  pickupRead,
  record,
  revision,
  shiftDate,
  siteDate,
} from "./pickup-state.ts";
import type { WriteResult } from "./pickup-state.ts";
import { NO_BUYER_SESSION_MESSAGE } from "./pickup-state.ts";
import { mountSlotPicker } from "./slot-picker.ts";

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
function pickupTimeZones(current = "") {
  const select = el("select");
  select.required = true;
  select.append(option("", "Choose a time zone"));

  const common = new Map([
    ["America/New_York", "Eastern (New York)"],
    ["America/Chicago", "Central (Chicago)"],
    ["America/Denver", "Mountain (Denver)"],
    ["America/Phoenix", "Arizona (Phoenix)"],
    ["America/Los_Angeles", "Pacific (Los Angeles)"],
    ["America/Anchorage", "Alaska (Anchorage)"],
    ["Pacific/Honolulu", "Hawaii (Honolulu)"],
  ]);
  const zones = Intl.supportedValuesOf?.("timeZone") ?? [];
  if (
    current &&
    current !== "UTC" &&
    !common.has(current) &&
    !zones.includes(current)
  )
    select.append(option(current, `${current.replaceAll("_", " ")} (current)`));

  const regional = el("optgroup");
  regional.label = "Common U.S. time zones";
  for (const [zone, label] of common) regional.append(option(zone, label));
  select.append(regional, option("UTC", "UTC"));

  const groups = new Map<string, HTMLOptGroupElement>();
  for (const zone of zones) {
    if (common.has(zone) || zone === "UTC") continue;
    const [region = "Other", ...parts] = zone.replaceAll("_", " ").split("/");
    let group = groups.get(region);
    if (!group) {
      group = el("optgroup");
      group.label = region;
      groups.set(region, group);
      select.append(group);
    }
    group.append(option(zone, parts.length ? parts.join(" / ") : region));
  }
  select.value = current;
  return select;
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
  const testCheckout =
    (root.dataset["checkoutMode"] ??
      root.closest<HTMLElement>("[data-checkout-mode]")?.dataset[
        "checkoutMode"
      ]) === "stripe-test";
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
  const addSite = root.querySelector<HTMLButtonElement>("[data-pickup-create]");
  const scopeControls = Array.from(
    root
      .closest(".location-map")
      ?.querySelectorAll<HTMLButtonElement>("[data-location-scope]") ?? [],
  );
  const scopeResult = root.querySelector<HTMLElement>(
    "[data-pickup-scope-result]",
  );
  const statusHome = status.parentElement!;
  const retryHome = retry.parentElement!;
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
  // Which customer credential the page holds: the checkout browser, a lookup, or a member sign-in.
  const source = ["buyer", "lookup", "member"].includes(
    root.dataset["pickupSource"] ?? "",
  )
    ? root.dataset["pickupSource"]!
    : "";
  const withSource = (path: string) =>
    admin || !source
      ? path
      : `${path}${path.includes("?") ? "&" : "?"}source=${source}`;
  const pickers: { destroy(): void }[] = [];
  function destroyPickers() {
    for (const picker of pickers.splice(0)) picker.destroy();
  }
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
  let siteDialog: {
    dialog: HTMLDialogElement;
    body: HTMLElement;
    actions: HTMLElement;
    dismiss: HTMLButtonElement[];
    inspect: HTMLButtonElement;
    reviseKey: () => void;
  } | null = null;
  let siteEditGeneration = 0;
  const disabled = new Map<
    | HTMLInputElement
    | HTMLSelectElement
    | HTMLTextAreaElement
    | HTMLButtonElement,
    boolean
  >();
  addSite?.addEventListener("click", () => openSiteEditor());
  for (const control of scopeControls) {
    control.addEventListener("click", () => {
      if (!dashboard || !selectStock(control.dataset["locationScope"] ?? ""))
        return;
      const url = new URL(location.href);
      writeSelectedLocation(url, selectedStock);
      history.replaceState(history.state, "", url);
      if (window.matchMedia("(width < 52rem)").matches) scopeResult?.focus();
    });
  }

  function feedback(text: string, error = false) {
    status.textContent = text;
    status.dataset["tone"] = error ? "error" : "normal";
    if (siteDialog) {
      siteDialog.actions.hidden = Boolean(writer.frozen || reviewPanel);
      for (const dismiss of siteDialog.dismiss)
        dismiss.disabled = !canDismissSiteDialog();
      siteDialog.inspect.hidden =
        pending || !writer.frozen || Boolean(reviewPanel);
      if (text && !reviewPanel) status.focus();
    }
  }
  function canDismissSiteDialog() {
    return !pending && !reading && !writer.frozen && !reviewPanel;
  }
  function lock() {
    for (const control of [addSite, ...scopeControls]) {
      if (!control) continue;
      if (!disabled.has(control)) disabled.set(control, control.disabled);
      control.disabled = true;
    }
    for (const scope of [
      content,
      siteDialog ? siteEditorForm : null,
      siteDialog?.actions,
      siteDialog ? reviewPanel : null,
    ]) {
      for (const control of scope?.querySelectorAll<
        | HTMLInputElement
        | HTMLSelectElement
        | HTMLTextAreaElement
        | HTMLButtonElement
      >("input, select, textarea, button") ?? []) {
        if (!disabled.has(control)) disabled.set(control, control.disabled);
        control.disabled = true;
      }
    }
  }
  function unlock() {
    for (const [control, wasDisabled] of disabled)
      control.disabled = wasDisabled;
    disabled.clear();
  }
  function resetEditor() {
    siteEditGeneration++;
    if (siteDialog) {
      siteDialog.dialog.close();
      retryHome.append(retry);
      statusHome.append(status);
      feedback("");
      siteDialog.dialog.remove();
      siteDialog = null;
    } else siteEditor?.remove();
    siteEditor = null;
    siteEditorForm = null;
  }
  function focusAddSite() {
    (addSite && !addSite.disabled ? addSite : refresh).focus({
      preventScroll: true,
    });
  }
  function clearReview() {
    reviewPanel?.remove();
    reviewPanel = null;
  }
  async function load(after = "") {
    if (reading || pending || reviewPanel) return false;
    const restoreAddFocus = siteDialog !== null;
    siteEditGeneration++;
    reading = true;
    refresh.disabled = true;
    if (addSite) addSite.disabled = true;
    for (const control of scopeControls) control.disabled = true;
    try {
      const value = await pickupRead(
        admin ? base : withSource(`${base}/context`),
      );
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
        hydrateLocalTimes(content);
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
            testCheckout
              ? "Test checkout status could not be verified. Refresh status."
              : "Checkout status could not be verified. Refresh status.",
          );
        csrf = value["csrfToken"];
        destroyPickers();
        content.replaceChildren();
        renderCustomer(value as unknown as CustomerPickupContext);
        hydrateLocalTimes(content);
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
      if (restoreAddFocus) resetEditor();
      lock();
      feedback(
        `${restoreAddFocus ? "Save confirmed. " : ""}${error instanceof Error ? error.message : "Pickup records are unavailable."} Existing bookings have not been assumed changed.`,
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
      if (restoreAddFocus) focusAddSite();
    }
  }
  type MutateOutcome = "saved" | "rejected" | "unknown" | "failed" | "busy";
  // After an unknown outcome only the exact retry may run: no new booking can be started.
  function pauseSchedulers() {
    destroyPickers();
    for (const host of content.querySelectorAll<HTMLElement>(
      "[data-pickup-picker-host]",
    ))
      host.replaceChildren(
        el(
          "p",
          "Choosing a time is paused until the earlier request is resolved. Use Retry exact request.",
          "pickup-muted",
        ),
      );
  }
  async function mutate(
    path: string,
    payload: Record<string, unknown>,
    resourceKey: string,
    exactRetry = false,
  ): Promise<MutateOutcome> {
    if (pending || reading) return "busy";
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
      return "failed";
    }
    pending = false;
    refresh.disabled = false;
    retry.disabled = false;
    if (result.kind === "uncertain" || result.kind === "blocked") {
      pauseSchedulers();
      retry.hidden = !writer.frozen;
      feedback(
        `The outcome is unknown. The server may have saved this request. Edits are locked; use Retry exact request to send the same operation and bytes. ${siteDialog ? "Refresh records to close this form and inspect current records without losing the exact retry." : "Refresh records to inspect current truth."} Reloading this page loses this in-memory retry, not the server's records.`,
        true,
      );
      return "unknown";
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
        return "rejected";
      }
      clearReview();
      unlock();
      destroyPickers();
      if (siteEditorForm && path.includes("/sites")) {
        feedback(
          `${result.error.message} Nothing was written. Your site form is retained.${siteDialog ? "" : " Refresh records before retrying stale revisions."}`,
          true,
        );
        if (result.error.code === "DUPLICATE_PICKUP_SITE")
          siteDialog?.reviseKey();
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
      return "rejected";
    }
    // A replay can predate later edits: never replace authoritative UI with its receipt.
    clearReview();
    unlock();
    destroyPickers();
    await load("Saved. Current server records reloaded.");
    return "saved";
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
          `No accessible ${testCheckout ? "test " : ""}orders were found in this browser. Use the same browser as checkout, refresh after checkout finishes, or contact the shop directly. Older, expired or revoked access cannot be recovered with a public order number.`,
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
            : testCheckout
              ? "Test checkout status"
              : "Order status",
      ),
      el(
        "p",
        `Order ${order.reference || orderReference(order.id)}`,
        "pickup-order-id",
      ),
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
        customerTime(booking),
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
        else if (order.instructionsWithheld === true)
          receipt.append(
            el(
              "p",
              "Arrival directions are shown when you sign in or use the browser you checked out with. Contact the shop if you need them.",
              "pickup-muted",
            ),
          );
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
            ? `Payment is not confirmed. Refresh status after ${testCheckout ? "test " : ""}checkout finishes. Returning here does not mark your order paid.`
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
        card.append(scheduler(order, card));
      else
        card.append(
          el(
            "p",
            order.sites.length
              ? "Online scheduling is unavailable or the rescheduling cutoff has passed. Your paid order and current appointment remain. Request help to arrange a time."
              : "No pickup location is currently configured for this order. Your paid order remains. Request help to arrange collection.",
          ),
        );
      if (!order.helpRequested)
        card.append(
          button("Request pickup help", () => askForHelp(card, order), true),
        );
    }
    return card;
  }

  function askForHelp(card: HTMLElement, order: CustomerPickupOrder) {
    confirmAction(
      card,
      "Ask the pickup desk for help",
      "This records a durable pickup help request for this paid order. It does not book, cancel, refund or send a message.",
      "Confirm help request",
      () => {
        void mutate(
          withSource(`${base}/help`),
          {
            operationId: crypto.randomUUID(),
            orderId: order.id,
            expectedOrderRevision: order.revision,
            expectedBookingRevision: order.booking?.revision ?? null,
          },
          order.id,
        );
      },
    );
  }

  // Rendered with a plain fallback; hydrateLocalTimes() rewrites it into the viewer's own time.
  function customerTime(booking: NonNullable<CustomerPickupOrder["booking"]>) {
    const time = el("time", appointmentWindow(booking), "pickup-time");
    time.dateTime = booking.startsAt;
    time.dataset["pickupStart"] = booking.startsAt;
    time.dataset["pickupEnd"] = booking.endsAt;
    time.dataset["siteZone"] = booking.timezone;
    return time;
  }

  function weekAvailability(
    value: unknown,
    site: PublicPickupSite,
    from: string,
  ): PickupAvailability {
    if (
      !isAvailability(value, site.key) ||
      value.slots.some(
        (slot) => slot.date < from || slot.date > shiftDate(from, 6),
      )
    )
      throw new Error("Availability could not be verified. Refresh choices.");
    if (value.site.timezone !== site.timezone)
      throw new Error(
        "The pickup point's timezone changed. Refresh records before choosing a time.",
      );
    return value;
  }

  function scheduler(order: CustomerPickupOrder, card: HTMLElement) {
    const section = el("section", "", "pickup-scheduler");
    section.dataset["pickupScheduler"] = "true";
    const host = el("div", "", "pickup-picker-host");
    host.dataset["pickupPickerHost"] = "true";
    section.append(
      el(
        "h4",
        order.booking ? "Choose a different time" : "Choose a pickup time",
      ),
      el(
        "p",
        order.booking
          ? "Your current appointment remains until a new booking succeeds. Availability is not a reservation; only confirming a time books it."
          : "Availability is not a reservation; only confirming a time books it.",
        "pickup-muted",
      ),
      host,
    );
    if (writer.frozen) {
      host.append(
        el(
          "p",
          "Choosing a time is paused until the earlier request is resolved. Use Retry exact request.",
          "pickup-muted",
        ),
      );
      return section;
    }
    const booking = order.booking;
    pickers.push(
      mountSlotPicker(host, {
        mode: "customer",
        sites: order.sites,
        current: booking
          ? {
              siteKey: booking.siteKey,
              startsAt: booking.startsAt,
              endsAt: booking.endsAt,
            }
          : null,
        ...(order.helpRequested
          ? {}
          : { requestHelp: () => askForHelp(card, order) }),
        loadWeek: async (siteKey, from) => {
          const chosen = order.sites.find((item) => item.key === siteKey);
          if (!chosen) throw new Error("Choose a listed pickup point.");
          const query = new URLSearchParams({
            orderId: order.id,
            siteKey,
            from,
            days: "7",
          });
          return weekAvailability(
            await pickupRead(withSource(`${base}/availability?${query}`)),
            chosen,
            from,
          );
        },
        confirm: async (slot, availability) => {
          if (pending || reading || writer.frozen)
            throw new Error("Another pickup change is in progress.");
          const outcome = await mutate(
            withSource(`${base}/booking`),
            {
              operationId: crypto.randomUUID(),
              orderId: order.id,
              siteKey: availability.site.key,
              date: slot.date,
              slotId: slot.id,
              expectedOrderRevision: availability.orderRevision,
              expectedSiteRevision: availability.site.revision,
              expectedSettingsRevision: availability.settingsRevision,
              expectedBookingRevision: availability.bookingRevision,
            },
            order.id,
          );
          if (outcome === "failed" || outcome === "busy")
            throw new Error(
              status.textContent || "That time could not be saved. Try again.",
            );
        },
      }),
    );
    return section;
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
      time.dataset["pickupStart"] = order.booking.startsAt;
      time.dataset["pickupEnd"] = order.booking.endsAt;
      time.dataset["siteZone"] = order.booking.timezone;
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
    row.append(open);
    // Collected or refunded orders have nothing left to schedule.
    if (order.state === "paid" || order.state === "partially_refunded") {
      const set = link(
        order.booking ? "Change time" : "Set time",
        `/inventory/orders/${encodeURIComponent(order.id)}#pickup`,
      );
      set.className = "pickup-row-set";
      set.setAttribute(
        "aria-label",
        `${order.booking ? "Change time" : "Set time"} for order ${shortId}`,
      );
      row.append(set);
    }
    return row;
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
  function selectStock(key: string) {
    if (
      !dashboard ||
      pending ||
      reading ||
      writer.frozen ||
      reviewPanel ||
      key === selectedStock
    )
      return false;
    if (
      siteEditorForm &&
      !window.confirm(
        "Discard this pickup editor and choose another inventory location?",
      )
    )
      return false;
    selectedStock = key;
    resetEditor();
    content.replaceChildren();
    renderLocationDetails(dashboard);
    return true;
  }

  function renderLocationDetails(value: AdminPickupDashboard) {
    const sites = el("div", "", "pickup-location-list");
    const stockLabels = new Map(
      value.stockLocations.map(({ key, label }) => [key, label]),
    );
    if (selectedStock && !stockLabels.has(selectedStock)) {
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
    if (addSite) {
      disabled.delete(addSite);
      addSite.disabled =
        value.sites.length >= 50 || !value.stockLocations.length;
    }
    if (!scopeControls.length && stockLabels.size > 1 && !fixedLocation) {
      const filter = el("select");
      filter.setAttribute("aria-label", "Inventory location");
      filter.append(option("", "All inventory locations"));
      for (const [key, label] of stockLabels) filter.append(option(key, label));
      filter.value = selectedStock;
      filter.addEventListener("change", () => {
        if (!selectStock(filter.value)) {
          filter.value = selectedStock;
          return;
        }
        content
          .querySelector<HTMLSelectElement>("select")
          ?.focus({ preventScroll: true });
      });
      sites.append(field("Inventory location", filter));
    }
    const related = value.sites.filter(
      (site) =>
        !selectedStock || site.stockLocationKeys.includes(selectedStock),
    );
    if (scopeResult) {
      const stock = stockLabels.get(selectedStock);
      const scope = stock ? `Supplied by ${stock}` : "All locations";
      scopeResult.textContent = `${scope} · ${related.length} pickup ${related.length === 1 ? "point" : "points"}`;
    }
    if (scopeControls.length) {
      const counts = new Map<string, number>();
      for (const site of value.sites)
        for (const key of site.stockLocationKeys)
          counts.set(key, (counts.get(key) ?? 0) + 1);
      for (const control of scopeControls) {
        const key = control.dataset["locationScope"] ?? "";
        control.setAttribute("aria-pressed", String(key === selectedStock));
        disabled.delete(control);
        control.disabled = Boolean(key && !stockLabels.has(key));
        const label = control.querySelector("[data-location-count]");
        if (label)
          label.textContent = String(
            key ? (counts.get(key) ?? 0) : value.sites.length,
          );
      }
    }
    if (!related.length)
      sites.append(
        el(
          "p",
          selectedStock
            ? "No pickup points use this stock location yet."
            : value.stockLocations.length
              ? "No pickup points yet."
              : "Add a stock location before creating a pickup point.",
          "pickup-empty",
        ),
      );
    for (const site of related) {
      const row = el("article", "", "pickup-location-row");
      const heading = el("div", "", "pickup-location-heading");
      const overview = el("div");
      const name = el("div", "", "pickup-location-name");
      name.append(
        el("h3", site.label),
        site.active
          ? statusBadge("Active", "ok", "check")
          : statusBadge("Inactive", "neutral", "minus"),
      );
      const suppliedBy = site.stockLocationKeys
        .filter((key) => key !== selectedStock)
        .map((key) => stockLabels.get(key) ?? key)
        .join(", ");
      const source = suppliedBy
        ? `${selectedStock ? "Also supplied by" : "Supplied by"} ${suppliedBy}`
        : !site.stockLocationKeys.length
          ? "No stock location linked"
          : "";
      const subtitle = [site.area, source].filter(Boolean).join(" · ");
      overview.append(name);
      if (subtitle) overview.append(el("p", subtitle, "pickup-muted"));
      const edit = button(
        "Edit",
        () => {
          void editSite(site.key);
        },
        true,
      );
      edit.setAttribute("aria-label", `Edit ${site.label}`);
      heading.append(overview, edit);
      const detail = el("details", "", "pickup-point");
      const summary = el("summary", "Hours & rules");
      summary.setAttribute("aria-label", `Hours & rules for ${site.label}`);
      const facts = el("dl", "", "pickup-point-facts");
      const fact = (label: string, ...values: (string | HTMLElement)[]) => {
        const row = el("div");
        const term = el("dt", label);
        const description = el("dd");
        description.append(...values);
        row.append(term, description);
        facts.append(row);
      };
      fact("Time zone", site.timezone);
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
      detail.append(summary, facts);
      row.append(heading, detail);
      sites.append(row);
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
    const section = site
      ? el("section", "", "pickup-card")
      : el("div", "", "location-dialog-body");
    siteEditor = section;
    if (site)
      section.append(
        el("h3", `Edit ${site.label}`),
        el(
          "p",
          "Use approved operational details only. Private instructions are returned to eligible confirmed paid appointments, not published as public hours.",
        ),
      );
    const form = el("form");
    siteEditorForm = form;
    const group = el("fieldset");
    const grid = el("div", "", "pickup-grid");
    const bookingGrid = site ? grid : el("div", "", "pickup-grid");
    const hours = site ? group : el("div", "", "pickup-create-hours");
    function disclosure(label: string, ...children: HTMLElement[]) {
      const details = el("details", "", "pickup-create-disclosure");
      details.append(el("summary", label), ...children);
      return details;
    }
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
    const name = site ? null : addText("label", "Public point name");
    const key = addText("key", "Immutable point key");
    key.readOnly = Boolean(site);
    key.pattern = "[a-z0-9][a-z0-9_\\-]*";
    key.maxLength = 80;
    if (site) addText("label", "Public point name");
    const area = addText("area", "Public area (optional)", false);
    const timezone = pickupTimeZones(site?.timezone);
    controls.set("timezone", timezone);
    grid.append(field("Time zone", timezone));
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
    let optional: HTMLDetailsElement | undefined;
    if (name) {
      const extras = el("div", "", "pickup-grid");
      extras.append(area.parentElement!, privateLabel, key.parentElement!);
      optional = disclosure(
        "Optional details & point ID",
        el(
          "p",
          "Arrival instructions are private. The point ID is based on the public name and cannot change once saved.",
          "pickup-muted",
        ),
        extras,
      );
      optional.classList.add("pickup-wide");
      let customizedKey = false;
      name.addEventListener("input", () => {
        if (!customizedKey) key.value = slugifyKey(name.value);
      });
      key.addEventListener("input", () => {
        customizedKey = key.value !== "";
        if (!customizedKey) key.value = slugifyKey(name.value);
      });
    }
    const active = checkbox("Active pickup point");
    active.input.checked = site?.active ?? false;
    if (site) grid.append(active.wrapper);
    const mappings = el("fieldset");
    mappings.className = "pickup-wide";
    mappings.append(
      el(
        "legend",
        site
          ? "Approved fulfillment-stock locations (choose at least one)"
          : "Stock locations (choose at least one)",
      ),
    );
    const labels = new Map<string, number>();
    for (const { label } of dashboard.stockLocations)
      labels.set(label, (labels.get(label) ?? 0) + 1);
    const locationInputs = dashboard.stockLocations.map((location) => {
      const check = checkbox(
        site || (labels.get(location.label) ?? 0) > 1
          ? `${location.label} (${location.key})`
          : location.label,
      );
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
    if (optional) grid.append(optional);
    const slots = el("select");
    slots.required = true;
    slots.append(
      option("", "Choose explicitly"),
      ...[15, 30, 60].map((number) => option(String(number), String(number))),
    );
    slots.value = String(site?.slotMinutes ?? "");
    controls.set("slotMinutes", slots);
    bookingGrid.append(field("Slot length (minutes)", slots));
    for (const [name, label, min, max] of [
      ["capacity", "Capacity per slot", 1, 20],
      ["noticeHours", "Minimum notice (hours)", 0, 168],
      ["horizonDays", "Booking horizon (days)", 1, 28],
      ["rescheduleCutoffHours", "Customer reschedule cutoff (hours)", 0, 168],
      ["travelBufferMinutes", "Cross-point travel buffer (minutes)", 0, 240],
    ] as const) {
      if (name === "capacity" || name === "horizonDays") {
        const select = el("select");
        select.required = true;
        select.append(
          option(
            "",
            name === "capacity" ? "Choose capacity" : "Choose number of days",
          ),
          ...Array.from({ length: max - min + 1 }, (_, index) => {
            const value = String(min + index);
            return option(value, value);
          }),
        );
        select.value = site ? String(site[name]) : "";
        controls.set(name, select);
        bookingGrid.append(field(label, select));
        continue;
      }
      const input = textInput("number", site ? String(site[name]) : "");
      input.required = true;
      input.min = String(min);
      input.max = String(max);
      input.step = "1";
      controls.set(name, input);
      bookingGrid.append(field(label, input));
    }
    if (site) group.append(grid);
    const weeklyBody = el("div");
    weeklyBody.append(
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
      weeklyBody.append(windows.node);
    }
    const exceptionBody = el("div");
    exceptionBody.append(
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
    exceptionBody.append(
      dates,
      button("Add closed date / alternate windows", () => addException(), true),
    );
    if (site)
      group.append(
        el("h4", "Weekly collection windows"),
        weeklyBody,
        el("h4", "Dated closures & alternate windows"),
        exceptionBody,
      );
    else
      hours.append(
        el(
          "p",
          "You can save an inactive point now and add hours later.",
          "pickup-muted",
        ),
        disclosure("Weekly hours", weeklyBody),
        disclosure("Dated closures & alternate hours", exceptionBody),
        active.wrapper,
      );
    const submit = el("button", "Save pickup point");
    submit.type = "submit";
    const actions = el("div", "", "pickup-actions");
    function dismissEditor() {
      if (siteDialog && !canDismissSiteDialog()) return;
      resetEditor();
      if (!site) focusAddSite();
    }
    const stepLabels = [
      "Point details",
      "Booking rules",
      "Hours & availability",
    ];
    const stepTitle = el("p", "", "pickup-create-progress");
    stepTitle.tabIndex = -1;
    const steps = [grid, bookingGrid, hours];
    let step = 0;
    const back = button(
      "Back",
      () => {
        if (canDismissSiteDialog() && step > 0) {
          feedback("");
          showStep(step - 1);
        }
      },
      true,
    );
    function showStep(index: number, focus = true) {
      step = index;
      steps.forEach((panel, i) => {
        panel.hidden = i !== index;
      });
      stepTitle.textContent = `Step ${index + 1} of ${steps.length} · ${stepLabels[index]}`;
      back.hidden = index === 0;
      submit.textContent =
        index === steps.length - 1 ? "Save pickup point" : "Continue";
      section.scrollTop = 0;
      if (focus) stepTitle.focus({ preventScroll: true });
    }
    function selectedLocations() {
      const selected = locationInputs
        .filter((location) => location.input.checked)
        .map((location) => location.key);
      if (!selected.length)
        throw new Error(
          "Select at least one approved fulfillment-stock location.",
        );
      if (selected.length > 20)
        throw new Error("Select at most 20 stock locations.");
      const zone = timezone.value.trim();
      try {
        if (/^[+-]/.test(zone)) throw new RangeError();
        siteDate(zone);
      } catch {
        throw new Error("Use an IANA timezone, not a fixed offset.");
      }
      return selected;
    }
    function validStep(index: number) {
      const invalid = Array.from(
        steps[index]!.querySelectorAll<
          HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement
        >("input, select, textarea"),
      ).find((input) => input.willValidate && !input.validity.valid);
      if (!invalid) return true;
      if (step !== index) showStep(index, false);
      for (
        let parent = invalid.parentElement;
        parent && parent !== steps[index];
        parent = parent.parentElement
      )
        if (parent instanceof HTMLDetailsElement) parent.open = true;
      invalid.reportValidity();
      return false;
    }
    if (site) {
      actions.append(submit, button("Discard editor", dismissEditor, true));
      group.append(actions);
      form.append(group);
    } else {
      form.noValidate = true;
      form.id = "new-pickup-point-form";
      submit.setAttribute("form", form.id);
      actions.classList.add("pickup-create-navigation");
      actions.append(back, submit);
      form.append(...steps);
      showStep(0, false);
    }
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (pending || reading || writer.frozen || reviewPanel) return;
      try {
        if (site && !form.reportValidity()) return;
        if (!site) {
          feedback("");
          if (!validStep(step)) return;
          if (step < steps.length - 1) {
            if (step === 0) selectedLocations();
            showStep(step + 1);
            return;
          }
        }
        const selected = selectedLocations();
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
        const collectionHours = Object.fromEntries(
          weekly.map((windows, day) => [day, windows.read()]),
        );
        if (
          !site &&
          active.input.checked &&
          ![
            ...Object.values(collectionHours),
            ...Object.values(overrides),
          ].some((windows) => windows.length)
        )
          throw new Error(
            "An active pickup point needs at least one collection window.",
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
          weekly: collectionHours,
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
    if (site) {
      content.append(section);
      section.scrollIntoView({ block: "start" });
      key.focus({ preventScroll: true });
    } else {
      const dialog = el("dialog", "", "location-dialog location-dialog-pickup");
      const heading = el("header", "", "location-dialog-heading");
      const title = el("h3", "Add pickup point");
      title.id = "new-pickup-point-title";
      dialog.setAttribute("aria-labelledby", title.id);
      const close = button("Close", dismissEditor, true);
      const inspect = button(
        "Refresh records",
        () => {
          if (pending || reading || !writer.frozen || reviewPanel) return;
          resetEditor();
          void load().finally(() => retry.focus({ preventScroll: true }));
        },
        true,
      );
      const recovery = el("div", "", "pickup-actions");
      recovery.append(retry, inspect);
      heading.append(title, close, stepTitle);
      const footer = el("footer", "", "pickup-create-footer");
      section.prepend(status);
      footer.append(recovery, actions);
      dialog.append(heading, section, footer);
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        dismissEditor();
      });
      siteDialog = {
        dialog,
        body: section,
        actions,
        dismiss: [close],
        inspect,
        reviseKey: () => {
          showStep(0, false);
          if (optional) optional.open = true;
          key.focus();
        },
      };
      feedback("");
      if (name) name.autofocus = true;
      root.append(dialog);
      dialog.showModal();
    }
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
    (siteDialog?.body ?? content).append(panel);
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
