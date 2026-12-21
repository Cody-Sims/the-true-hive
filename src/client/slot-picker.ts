/*
 * Shared pickup slot picker: a seven-day strip, times grouped Morning /
 * Afternoon / Evening, and one confirm button. Mounted by the operator order
 * page (mode "operator") and the customer page (mode "customer").
 *
 *   import "../styles/slot-picker.css";           // from the Astro component
 *   import { mountSlotPicker } from "./slot-picker.ts";
 *
 *   const picker = mountSlotPicker(host, {
 *     mode: "customer",
 *     sites: order.sites,                          // chooser hidden for one site
 *     current: order.booking && { siteKey, startsAt, endsAt },
 *     // MUST ask the server for days=7; the picker groups slots by slot.date.
 *     loadWeek: (siteKey, from) =>
 *       readAvailability(`...&siteKey=${siteKey}&from=${from}&days=7`),
 *     // The caller performs the mutation (PickupWriter). Throw to show an
 *     // inline message; the picker never reserves or writes anything itself.
 *     confirm: async (slot, availability) => { await book(slot, availability); },
 *     requestHelp: () => openHelp(),               // optional "Request help" link
 *     disabledReason: order.canSchedule ? undefined : "...",
 *   });
 *   picker.reset();    // back to the first week, nothing selected
 *   picker.destroy();  // remove the picker and ignore late responses
 *
 * Times are shown in the viewer's own zone (see ../domain/pickup-display.ts);
 * only server-returned slots are ever offered. Dates are the pickup point's
 * calendar dates, as the availability API defines them.
 */
import {
  dayChipLabel,
  formatPickupClock,
  formatPickupWindow,
  partOfDay,
  viewerZone,
} from "../domain/pickup-display.ts";
import type {
  PickupAvailability,
  PickupSlot,
  PublicPickupSite,
} from "../domain/pickup.ts";
import { shiftDate, siteDate } from "./pickup-state.ts";

export interface SlotPickerOptions {
  sites: PublicPickupSite[];
  current?: { siteKey: string; startsAt: string; endsAt: string } | null;
  mode: "operator" | "customer";
  loadWeek(siteKey: string, fromDate: string): Promise<PickupAvailability>;
  confirm(slot: PickupSlot, availability: PickupAvailability): Promise<void>;
  disabledReason?: string;
  today?(siteZone: string): string;
  horizonDays?: number;
  requestHelp?: () => void;
}

const GROUPS = ["Morning", "Afternoon", "Evening"] as const;
let instances = 0;

type Child = Node | string | null | undefined | false;
function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false) continue;
    node.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children) if (child) node.append(child);
  return node;
}

export function mountSlotPicker(
  root: HTMLElement,
  options: SlotPickerOptions,
): { destroy(): void; reset(): void } {
  const id = `sp${++instances}`;
  const horizon = Math.max(
    7,
    Math.min(Math.trunc(options.horizonDays ?? 28), 90),
  );
  const weeks = Math.ceil(horizon / 7);
  const wrap = h("div", {
    class: "slot-picker",
    "data-slot-picker": "",
    "data-mode": options.mode,
  });
  root.replaceChildren(wrap);

  if (options.disabledReason || options.sites.length === 0) {
    wrap.append(
      h(
        "p",
        { class: "sp-note", role: "note" },
        options.disabledReason ??
          "Pickup times are not available for this order right now.",
      ),
    );
    return { destroy: () => wrap.remove(), reset() {} };
  }

  let dead = false;
  let sequence = 0;
  let current = options.current ?? null;
  let siteKey =
    options.sites.find((site) => site.key === current?.siteKey)?.key ??
    options.sites[0]!.key;
  let weekIndex = 0;
  let availability: PickupAvailability | null = null;
  let status: "loading" | "ready" | "error" = "loading";
  let failure = "";
  let day: string | null = null;
  let selected: PickupSlot | null = null;
  let busy = false;
  let slots: PickupSlot[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const site = () =>
    options.sites.find((item) => item.key === siteKey) ?? options.sites[0]!;
  const today = () =>
    (options.today ?? ((zone: string) => siteDate(zone)))(site().timezone);
  const weekStart = () => shiftDate(today(), weekIndex * 7);
  const weekDates = () =>
    Array.from({ length: 7 }, (_, index) => shiftDate(weekStart(), index));

  const live = h("p", {
    class: "sp-sr",
    role: "status",
    "aria-live": "polite",
  });
  const announce = (text: string) => {
    live.textContent = "";
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!dead) live.textContent = text;
    }, 60);
  };

  const select = h("select", {
    id: `${id}-site`,
    class: "sp-select",
    name: `${id}-site`,
  });
  for (const item of options.sites)
    select.append(
      h(
        "option",
        { value: item.key },
        item.area ? `${item.label} · ${item.area}` : item.label,
      ),
    );
  select.value = siteKey;
  const siteField = h(
    "div",
    { class: "sp-field", hidden: options.sites.length < 2 },
    h("label", { for: `${id}-site`, class: "sp-label" }, "Pickup point"),
    select,
  );

  const previous = h(
    "button",
    {
      type: "button",
      class: "sp-btn sp-nav",
      "aria-label": "Previous week",
      title: "Previous week",
    },
    "‹",
  );
  const next = h(
    "button",
    {
      type: "button",
      class: "sp-btn sp-nav",
      "aria-label": "Next week",
      title: "Next week",
    },
    "›",
  );
  const range = h("p", { class: "sp-range", tabindex: "-1" });
  const days = h(
    "fieldset",
    { class: "sp-days" },
    h("legend", { class: "sp-legend" }, "Choose a day"),
  );
  const strip = h("div", { class: "sp-strip" });
  days.append(strip);
  const times = h("div", { class: "sp-times" });
  const summaryLabel = h("p", { class: "sp-summary-label" });
  const summaryTime = h("p", { class: "sp-summary-time" });
  const summaryNote = h("p", { class: "sp-summary-note" });
  const summaryPoint = h("p", { class: "sp-summary-point" });
  const problem = h("p", { class: "sp-error", role: "alert", hidden: true });
  const confirm = h("button", { type: "button", class: "sp-btn sp-primary" });
  const refresh = h(
    "button",
    { type: "button", class: "sp-btn sp-secondary", hidden: true },
    "Refresh times",
  );
  const summary = h(
    "div",
    { class: "sp-summary", hidden: true },
    summaryLabel,
    summaryTime,
    summaryNote,
    summaryPoint,
    problem,
    h("div", { class: "sp-actions" }, confirm, refresh),
  );
  wrap.append(
    siteField,
    h(
      "div",
      { class: "sp-weekbar" },
      previous,
      h(
        "div",
        { class: "sp-weekhead" },
        h("p", { class: "sp-eyebrow" }, "Week of"),
        range,
      ),
      next,
    ),
    days,
    times,
    summary,
    live,
  );

  function dateLabel(iso: string) {
    const label = dayChipLabel(iso);
    return `${label.month} ${label.day}`;
  }
  const countFor = (date: string) =>
    slots.filter((slot) => slot.date === date).length;

  function syncControls() {
    const locked = busy;
    previous.disabled = locked || weekIndex <= 0;
    next.disabled = locked || weekIndex >= weeks - 1;
    select.disabled = locked;
    for (const input of wrap.querySelectorAll<HTMLInputElement>(".sp-input"))
      input.disabled = locked || input.dataset["empty"] === "1";
    confirm.disabled = locked || !selected || isCurrent(selected);
    refresh.disabled = locked;
    wrap.toggleAttribute("data-busy", locked);
    wrap.setAttribute("aria-busy", String(locked || status === "loading"));
  }

  function isCurrent(slot: PickupSlot | null) {
    return Boolean(
      slot &&
      current &&
      current.siteKey === slot.siteKey &&
      Date.parse(current.startsAt) === Date.parse(slot.startsAt),
    );
  }

  function renderDays() {
    const dates = weekDates();
    const first = dates[0]!;
    const last = dates[6]!;
    range.textContent = `${dateLabel(first)} – ${dateLabel(last)}`;
    const now = today();
    strip.replaceChildren(
      ...dates.map((date) => {
        const label = dayChipLabel(date);
        const count = status === "ready" ? countFor(date) : 0;
        const input = h("input", {
          type: "radio",
          class: "sp-input",
          name: `${id}-day`,
          value: date,
          ...(count === 0 ? { "data-empty": "1" } : {}),
        });
        input.checked = date === day;
        return h(
          "label",
          { class: "sp-day", "data-date": date },
          input,
          h(
            "span",
            { class: "sp-day-week" },
            date === now ? "Today" : label.weekday,
          ),
          h("span", { class: "sp-day-num" }, label.day),
          h("span", { class: "sp-day-month" }, label.month),
          h(
            "span",
            { class: "sp-day-count" },
            status !== "ready"
              ? "…"
              : count === 0
                ? "None"
                : count === 1
                  ? "1 time"
                  : `${count} times`,
          ),
        );
      }),
    );
  }

  function stateBlock(message: string, ...actions: Child[]) {
    return h(
      "div",
      { class: "sp-state" },
      h("p", {}, message),
      actions.some(Boolean)
        ? h("div", { class: "sp-actions" }, ...actions)
        : null,
    );
  }

  function helpButton() {
    if (!options.requestHelp) return null;
    const button = h(
      "button",
      { type: "button", class: "sp-btn sp-secondary" },
      "Request help",
    );
    button.addEventListener("click", () => options.requestHelp?.());
    return button;
  }

  function renderTimes() {
    times.removeAttribute("aria-busy");
    if (status === "loading") {
      times.setAttribute("aria-busy", "true");
      times.replaceChildren(stateBlock("Loading available times…"));
      return;
    }
    if (status === "error") {
      const retry = h(
        "button",
        { type: "button", class: "sp-btn sp-secondary" },
        "Try again",
      );
      retry.addEventListener("click", () => void load());
      times.replaceChildren(stateBlock(failure, retry, helpButton()));
      return;
    }
    const open = slots.filter((slot) => slot.date === day);
    if (!day || open.length === 0) {
      const later = h(
        "button",
        { type: "button", class: "sp-btn sp-secondary" },
        "Look at next week",
      );
      later.addEventListener("click", () => go(1, later));
      times.replaceChildren(
        stateBlock(
          slots.length === 0
            ? weekIndex < weeks - 1
              ? "No openings this week. Try next week."
              : "No openings this week, and there are no later weeks to show."
            : "Choose a day with open times.",
          slots.length === 0 && weekIndex < weeks - 1 ? later : null,
          slots.length === 0 ? helpButton() : null,
        ),
      );
      return;
    }
    // Groups follow the viewer's own clock; the chips stay on the point's dates.
    const viewer = viewerZone();
    const groups = new Map<string, PickupSlot[]>();
    for (const slot of open) {
      const key = partOfDay(slot.startsAt, viewer);
      groups.set(key, [...(groups.get(key) ?? []), slot]);
    }
    times.replaceChildren(
      ...GROUPS.filter((name) => groups.has(name)).map((name) =>
        h(
          "fieldset",
          { class: "sp-group" },
          h("legend", { class: "sp-legend" }, name),
          h(
            "div",
            { class: "sp-slots" },
            ...groups.get(name)!.map((slot) => timeChoice(slot)),
          ),
        ),
      ),
    );
  }

  function timeChoice(slot: PickupSlot) {
    const label = formatPickupClock(
      slot.startsAt,
      slot.endsAt,
      slot.timezone || site().timezone,
      viewerZone(),
      slot.date,
    );
    const input = h("input", {
      type: "radio",
      class: "sp-input",
      name: `${id}-time`,
      value: slot.id,
    });
    input.checked = selected?.id === slot.id;
    const here = isCurrent(slot);
    const choice = h(
      "label",
      { class: "sp-time", "data-slot": slot.id },
      input,
      label.day ? h("span", { class: "sp-time-day" }, label.day) : null,
      h("span", { class: "sp-time-clock" }, label.clock),
      label.secondary
        ? h("span", { class: "sp-time-note" }, label.secondary)
        : null,
      here ? h("span", { class: "sp-time-note" }, "Current time") : null,
    );
    choice.classList.toggle("is-selected", input.checked);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        input.checked = true;
        choose(slot);
        confirm.focus();
      }
    });
    input.addEventListener("change", () => choose(slot));
    return choice;
  }

  function renderSummary() {
    for (const label of times.querySelectorAll(".sp-time"))
      label.classList.toggle(
        "is-selected",
        label.getAttribute("data-slot") === selected?.id,
      );
    summary.hidden = !selected;
    if (!selected) return;
    const parts = formatPickupWindow(
      selected.startsAt,
      selected.endsAt,
      selected.timezone || site().timezone,
    );
    summaryLabel.textContent = current
      ? "New pickup time"
      : options.mode === "customer"
        ? "Your pickup time"
        : "Pickup time";
    summaryTime.textContent = parts.primary;
    summaryNote.textContent = parts.secondary ?? "";
    summaryNote.hidden = !parts.secondary;
    const point = site();
    summaryPoint.textContent = point.area
      ? `${point.label} · ${point.area}`
      : point.label;
    confirm.textContent = busy
      ? "Saving…"
      : isCurrent(selected)
        ? options.mode === "customer"
          ? "This is already your pickup time"
          : "Already the booked time"
        : current
          ? "Move pickup to this time"
          : "Confirm pickup time";
  }

  function choose(slot: PickupSlot) {
    if (busy) return;
    selected = slot;
    clearProblem();
    renderSummary();
    syncControls();
    const parts = formatPickupWindow(
      slot.startsAt,
      slot.endsAt,
      slot.timezone || site().timezone,
    );
    announce(`Selected ${parts.primary}. Confirm to save it.`);
    summary.scrollIntoView({
      block: "nearest",
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  }

  function clearProblem() {
    problem.hidden = true;
    problem.textContent = "";
    refresh.hidden = true;
  }

  function renderAll() {
    renderDays();
    renderTimes();
    renderSummary();
    syncControls();
  }

  async function load(saved = false) {
    const ticket = ++sequence;
    status = "loading";
    selected = null;
    clearProblem();
    slots = [];
    availability = null;
    renderAll();
    // After a save, focus moves to a stable heading and the save announcement
    // is not replaced by the refresh's loading message.
    if (saved) range.focus();
    else announce("Loading available times");
    try {
      const response = await options.loadWeek(siteKey, weekStart());
      if (dead || ticket !== sequence) return;
      if (!response || !Array.isArray(response.slots))
        throw new Error("Available times could not be read.");
      const dates = new Set(weekDates());
      availability = response;
      slots = response.slots
        .filter((slot) => dates.has(slot.date))
        .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));
      status = "ready";
      day =
        (day && countFor(day) > 0 ? day : null) ??
        weekDates().find((date) => countFor(date) > 0) ??
        null;
      renderAll();
      const total = slots.length;
      announce(
        saved
          ? "Pickup time saved."
          : total === 0
            ? "No openings this week."
            : `${total} open ${total === 1 ? "time" : "times"} this week.`,
      );
    } catch (error) {
      if (dead || ticket !== sequence) return;
      status = "error";
      failure =
        error instanceof Error && error.message
          ? error.message
          : "Available times could not be loaded.";
      renderAll();
      announce(saved ? `Pickup time saved. ${failure}` : failure);
    }
  }

  function go(step: number, from?: HTMLButtonElement) {
    const target = Math.min(weeks - 1, Math.max(0, weekIndex + step));
    if (target === weekIndex) return;
    weekIndex = target;
    day = null;
    void load();
    if (from && (from.disabled || !from.isConnected)) {
      const other = from === previous ? next : from === next ? previous : next;
      (other.disabled
        ? strip.querySelector<HTMLElement>("input:not(:disabled)")
        : other
      )?.focus();
    }
  }

  previous.addEventListener("click", () => go(-1, previous));
  next.addEventListener("click", () => go(1, next));
  select.addEventListener("change", () => {
    siteKey = select.value;
    weekIndex = 0;
    day = null;
    void load();
  });
  strip.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement;
    if (!target.matches(".sp-input")) return;
    day = target.value;
    selected = null;
    clearProblem();
    renderTimes();
    renderSummary();
    syncControls();
    const count = countFor(day);
    announce(
      `${count} open ${count === 1 ? "time" : "times"} on ${formatDay(day)}.`,
    );
  });
  function formatDay(iso: string) {
    const label = dayChipLabel(iso);
    return `${label.weekday}, ${label.month} ${label.day}`;
  }
  refresh.addEventListener("click", () => void load());
  confirm.addEventListener("click", async () => {
    if (busy || !selected || !availability) return;
    const chosen = selected;
    busy = true;
    clearProblem();
    renderSummary();
    syncControls();
    try {
      await options.confirm(chosen, availability);
      if (dead) return;
      busy = false;
      current = {
        siteKey: chosen.siteKey,
        startsAt: chosen.startsAt,
        endsAt: chosen.endsAt,
      };
      await load(true);
    } catch (error) {
      if (dead) return;
      busy = false;
      problem.textContent =
        error instanceof Error && error.message
          ? error.message
          : "That time could not be saved. Try again.";
      problem.hidden = false;
      refresh.hidden = false;
      renderSummary();
      syncControls();
      confirm.focus();
    }
  });

  renderAll();
  void load();

  return {
    destroy() {
      dead = true;
      clearTimeout(timer);
      wrap.remove();
    },
    reset() {
      if (dead) return;
      siteKey =
        options.sites.find((item) => item.key === options.current?.siteKey)
          ?.key ?? options.sites[0]!.key;
      current = options.current ?? null;
      select.value = siteKey;
      weekIndex = 0;
      day = null;
      busy = false;
      void load();
    },
  };
}
