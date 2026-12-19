import {
  formatDualMass,
  fromMilligrams,
  toMilligrams,
  type MassUnit,
} from "../domain/mass.ts";
import type { MakerWorkspace } from "../server/inventory/maker.ts";
import {
  costPerUnit,
  preferredDisplayUnit,
  SUPPLY_KEY_MESSAGE,
  SUPPLY_KEY_PATTERN,
  slugifySupplyKey,
  supplyAction,
} from "../domain/supply-catalog.ts";
import { confirmDialog } from "./confirm-dialog.ts";

export type ShowStatus = (message: string, isError?: boolean) => void;
export type ApiCall = (
  url: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body?: unknown,
) => Promise<{
  ok: boolean;
  data: { error?: { message?: string } } & Record<string, unknown>;
}>;

export interface SupplyContext {
  section: HTMLElement;
  state: Partial<MakerWorkspace>;
  showStatus: ShowStatus;
  getUnit: () => "oz" | "g";
  api: ApiCall;
}

const KEY_PATTERN = new RegExp(`^${SUPPLY_KEY_PATTERN}$`);
const field = <T extends HTMLElement>(form: ParentNode, name: string) =>
  form.querySelector<T>(`[name="${name}"]`);

/** Reload the supplies page on a supply, with a flag that shows a confirmation. */
function goToSupply(key: string, saved: string) {
  window.location.assign(
    `/inventory/supplies?supply=${encodeURIComponent(key)}&saved=${saved}`,
  );
}

export function initSupplyCreate({
  section,
  showStatus,
  getUnit,
  api,
}: SupplyContext) {
  const form = section.querySelector<HTMLFormElement>(
    'form[data-maker-form="create-supply"]',
  );
  if (!form) return;
  const name = field<HTMLInputElement>(form, "name")!;
  const key = field<HTMLInputElement>(form, "key")!;
  const unitSelect = field<HTMLSelectElement>(form, "unit")!;
  const details = form.querySelector<HTMLDetailsElement>("[data-key-details]");
  const error = form.querySelector<HTMLElement>("[data-key-error]");
  let keyTouched = false;
  unitSelect.value = getUnit();

  const checkKey = () => {
    const value = key.value.trim();
    const message = !value
      ? "Add letters or numbers to the name, or type a short ID."
      : KEY_PATTERN.test(value)
        ? ""
        : SUPPLY_KEY_MESSAGE;
    key.setCustomValidity(message);
    if (error) error.textContent = message;
  };
  name.addEventListener("input", () => {
    if (!keyTouched) {
      key.value = slugifySupplyKey(name.value);
      checkKey();
    }
  });
  key.addEventListener("input", () => {
    keyTouched = true;
    checkKey();
  });
  key.addEventListener("invalid", () => {
    if (details) details.open = true;
  });
  checkKey();
  if (error) error.textContent = "";

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    checkKey();
    if (!form.reportValidity()) return;
    const data = new FormData(form);
    const unit = String(data.get("unit") || "oz");
    const opening = Number(data.get("opening") || 0);
    const supplyKey = String(data.get("key") || "").trim();
    const reason = String(data.get("reason") || "").trim();
    const res = await api("/api/admin/supplies", "POST", {
      operationId: crypto.randomUUID(),
      supply: {
        key: supplyKey,
        name: String(data.get("name") || "").trim(),
        category: String(data.get("category") || "oil"),
        preferredUnit: preferredDisplayUnit(unit),
        reorderThreshold: {
          quantity: Number(data.get("threshold") || 0),
          unit,
        },
        notes: "",
      },
      ...(opening > 0
        ? {
            initialStock: {
              quantity: opening,
              unit,
              reason: reason || "Initial scale weigh-in",
            },
          }
        : {}),
    });
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not create supply.",
        true,
      );
    goToSupply(supplyKey, "created");
  });
}

export function initSupplies({
  section,
  state,
  showStatus,
  getUnit,
  api,
}: SupplyContext) {
  const supplies = state.supplies ?? [];
  const mobileQuery = window.matchMedia("(max-width: 64rem)");
  const sheet = section.querySelector<HTMLDialogElement>("[data-maker-sheet]");
  const sheetBody = section.querySelector<HTMLElement>(
    "[data-maker-sheet-body]",
  );
  const sheetTitle = section.querySelector<HTMLElement>(
    "[data-maker-sheet-title]",
  );
  const host = section.querySelector<HTMLElement>(
    "[data-supply-inspector-host]",
  );
  const inspector = section.querySelector<HTMLElement>(
    "[data-supply-inspector]",
  );
  const placeholder = section.querySelector<HTMLElement>(
    "[data-supply-placeholder]",
  );
  const adjustForm = section.querySelector<HTMLFormElement>(
    'form[data-maker-form="adjust-supply"]',
  );
  const editForm = section.querySelector<HTMLFormElement>(
    'form[data-maker-form="edit-supply"]',
  );
  const previewEl = section.querySelector<HTMLElement>(
    "[data-supply-adjust-preview]",
  );
  const hintEl = section.querySelector<HTMLElement>("[data-action-hint]");
  const costField = section.querySelector<HTMLElement>("[data-cost-field]");
  const archiveBtn = section.querySelector<HTMLButtonElement>(
    "[data-maker-archive]",
  );
  const saveWhy = section.querySelector<HTMLElement>("[data-save-reason]");
  const saveBtn = adjustForm?.querySelector<HTMLButtonElement>(
    'button[type="submit"]',
  );
  let selectedKey =
    adjustForm?.querySelector<HTMLInputElement>('input[name="supplyKey"]')
      ?.value || "";
  let opener: HTMLElement | null = null;
  let reasonTouched = false;
  let editBaseline = { value: "", unit: "oz" };

  const current = () => supplies.find((s) => s.key === selectedKey);
  const restoreSheet = () => {
    if (host && inspector && inspector.parentElement !== host)
      host.appendChild(inspector);
    const heading = inspector?.querySelector<HTMLElement>("[data-supply-name]");
    if (heading) heading.hidden = false;
    if (sheet?.open) sheet.close();
  };
  section
    .querySelector("[data-close-maker-sheet]")
    ?.addEventListener("click", restoreSheet);
  sheet?.addEventListener("close", () => {
    restoreSheet();
    opener?.focus();
  });
  mobileQuery.addEventListener("change", (event) => {
    if (!event.matches) restoreSheet();
  });

  const setThresholdField = (unit: MassUnit) => {
    const supply = current();
    if (!editForm || !supply) return;
    const unitSelect = field<HTMLSelectElement>(editForm, "thresholdUnit")!;
    const input = field<HTMLInputElement>(editForm, "threshold")!;
    unitSelect.value = unit;
    const value = fromMilligrams(supply.reorderThresholdMg, unit);
    input.value = String(Number(value.toFixed(unit === "g" ? 1 : 3)));
    editBaseline = { value: input.value, unit };
  };

  const renderBalance = () => {
    const supply = current();
    const balEl = section.querySelector<HTMLElement>("[data-supply-balance]");
    if (!supply || !balEl) return;
    const fmt = formatDualMass(supply.onHandMg, getUnit());
    balEl.replaceChildren();
    const strong = document.createElement("strong");
    strong.textContent = fmt.main;
    const sub = document.createElement("span");
    sub.className = "muted";
    sub.textContent = `(${fmt.sub})`;
    balEl.append(strong, " on hand ", sub);
  };

  const updateAdjust = () => {
    const supply = current();
    if (!supply || !adjustForm || !previewEl || !saveBtn) return;
    const data = new FormData(adjustForm);
    const action = supplyAction(String(data.get("action") || "restock"));
    const qty = Number(data.get("quantity") || 0);
    const unit = String(data.get("unit") || "oz") as MassUnit;
    const restock = action?.value === "restock";
    if (hintEl && action) hintEl.textContent = action.hint;
    if (costField) costField.hidden = !restock;
    const reason = field<HTMLInputElement>(adjustForm, "reason")!;
    if (!reasonTouched && action) reason.value = action.reason;
    const why = (message: string) => {
      if (!saveWhy) return;
      saveWhy.textContent = message;
      saveWhy.hidden = !message;
    };
    if (!Number.isFinite(qty) || qty <= 0) {
      previewEl.textContent = "";
      previewEl.dataset.tone = "info";
      saveBtn.disabled = true;
      why("Enter a quantity to save.");
      return;
    }
    const mg = toMilligrams(qty, unit);
    const after = supply.onHandMg + (action?.sign ?? 1) * mg;
    const primary = getUnit();
    const before = formatDualMass(supply.onHandMg, primary);
    const next = formatDualMass(after, primary);
    if (after < 0) {
      previewEl.dataset.tone = "bad";
      previewEl.textContent = `Blocked: ${before.main} cannot go below zero. Check the quantity and unit.`;
      saveBtn.disabled = true;
      why("Fix the quantity first: it would take the balance below zero.");
      return;
    }
    previewEl.dataset.tone = "ok";
    let text = `Preview: ${before.main} (${before.sub}) → ${next.main} (${next.sub})`;
    const per = restock ? costPerUnit(Number(data.get("cost")), qty) : null;
    if (per !== null && String(data.get("cost")).trim())
      text += ` · about $${per.toFixed(2)} per ${unit}`;
    previewEl.textContent = text;
    saveBtn.disabled = !reason.value.trim();
    why(reason.value.trim() ? "" : "Add a reason to save.");
  };

  const resetAdjust = () => {
    if (!adjustForm) return;
    adjustForm.reset();
    reasonTouched = false;
    field<HTMLSelectElement>(adjustForm, "unit")!.value = getUnit();
    updateAdjust();
  };

  const selectSupply = (
    key: string,
    options: { open?: boolean; focus?: boolean; from?: HTMLElement } = {},
  ) => {
    const supply = supplies.find((s) => s.key === key);
    if (!supply || !inspector) return;
    selectedKey = supply.key;
    inspector.hidden = false;
    if (placeholder) placeholder.hidden = true;
    section
      .querySelectorAll<HTMLElement>("[data-supply-row]")
      .forEach((row) => {
        const on = row.dataset.supplyRow === key;
        row.classList.toggle("is-selected", on);
        const button = row.querySelector("[data-inspect-supply]");
        if (on) button?.setAttribute("aria-current", "true");
        else button?.removeAttribute("aria-current");
      });
    const nameEl = section.querySelector<HTMLElement>("[data-supply-name]");
    if (nameEl) nameEl.textContent = supply.name;
    renderBalance();
    if (adjustForm) {
      field<HTMLInputElement>(adjustForm, "supplyKey")!.value = supply.key;
      field<HTMLInputElement>(adjustForm, "expectedRevision")!.value = String(
        supply.revision,
      );
      resetAdjust();
    }
    if (editForm) {
      field<HTMLInputElement>(editForm, "name")!.value = supply.name;
      field<HTMLTextAreaElement>(editForm, "notes")!.value = supply.notes;
      setThresholdField(getUnit());
    }
    const meta = section.querySelector<HTMLElement>("[data-supply-meta]");
    if (meta)
      meta.textContent = `Short ID ${supply.key} · Revision ${supply.revision}`;
    section
      .querySelector<HTMLAnchorElement>("[data-supply-history-link]")
      ?.setAttribute(
        "href",
        `/inventory/supplies/history?supplyKey=${encodeURIComponent(supply.key)}`,
      );
    if (archiveBtn)
      archiveBtn.textContent = supply.archived
        ? "Restore supply"
        : "Archive supply";
    host?.setAttribute("aria-label", `Restock panel for ${supply.name}`);
    if (options.open && mobileQuery.matches && sheet && sheetBody) {
      opener = options.from ?? null;
      if (sheetTitle) sheetTitle.textContent = supply.name;
      sheetBody.appendChild(inspector);
      // The sheet title is the one heading while the inspector sits inside the dialog.
      if (nameEl) nameEl.hidden = true;
      if (!sheet.open) sheet.showModal();
    } else if (options.focus && host) {
      host.focus({ preventScroll: true });
      host.scrollIntoView({ block: "nearest" });
    }
  };

  section
    .querySelectorAll<HTMLButtonElement>("[data-inspect-supply]")
    .forEach((btn) => {
      btn.addEventListener("click", () =>
        selectSupply(btn.dataset.inspectSupply || "", {
          open: true,
          focus: true,
          from: btn,
        }),
      );
    });

  // Pointer convenience: the whole row opens the inspector. The name button stays
  // the one keyboard control, so clicks on it (or any control in the row) are not repeated.
  section.querySelectorAll<HTMLElement>("[data-supply-row]").forEach((row) => {
    row.addEventListener("click", (event) => {
      if ((event.target as HTMLElement).closest("button, a, input, select"))
        return;
      const button = row.querySelector<HTMLButtonElement>(
        "[data-inspect-supply]",
      );
      selectSupply(row.dataset.supplyRow || "", {
        open: true,
        focus: true,
        ...(button ? { from: button } : {}),
      });
    });
  });

  // Filters
  const filtersForm = section.querySelector<HTMLFormElement>(
    "[data-maker-filters]",
  );
  const countEl = section.querySelector<HTMLElement>("[data-supply-count]");
  const emptyEl = section.querySelector<HTMLElement>("[data-supply-empty]");
  const table = section.querySelector<HTMLElement>("[data-supply-table]");
  const applyFilters = () => {
    if (!filtersForm) return;
    const data = new FormData(filtersForm);
    const query = String(data.get("search") || "")
      .trim()
      .toLowerCase();
    const category = String(data.get("category") || "all");
    const status = String(data.get("status") || "all");
    let shown = 0;
    let scope = 0;
    section
      .querySelectorAll<HTMLElement>("[data-supply-row]")
      .forEach((row) => {
        const supply = supplies.find((s) => s.key === row.dataset.supplyRow);
        if (!supply) return;
        const out = supply.onHandMg <= 0;
        const low =
          !out &&
          supply.reorderThresholdMg > 0 &&
          supply.onHandMg <= supply.reorderThresholdMg;
        const inScope =
          status === "archived" ? supply.archived : !supply.archived;
        const matchesStatus =
          status === "archived" ||
          status === "all" ||
          (status === "restock" && (out || low)) ||
          (status === "low" && low) ||
          (status === "out" && out);
        const matches =
          inScope &&
          matchesStatus &&
          (category === "all" || supply.category === category) &&
          (!query || supply.name.toLowerCase().includes(query));
        if (inScope) scope += 1;
        row.hidden = !matches;
        if (matches) shown += 1;
      });
    if (countEl)
      countEl.textContent = `${shown} of ${scope} ${scope === 1 ? "supply" : "supplies"} shown`;
    if (emptyEl) emptyEl.hidden = shown > 0 || supplies.length === 0;
    if (table) table.hidden = shown === 0;
  };
  filtersForm?.addEventListener("input", applyFilters);
  filtersForm?.addEventListener("change", applyFilters);
  filtersForm?.addEventListener("submit", (event) => event.preventDefault());
  section
    .querySelector("[data-clear-supply-filters]")
    ?.addEventListener("click", () => {
      filtersForm?.reset();
      applyFilters();
      filtersForm?.querySelector<HTMLInputElement>("input")?.focus();
    });
  section
    .querySelector("[data-show-restock]")
    ?.addEventListener("click", () => {
      const status = filtersForm?.elements.namedItem(
        "status",
      ) as HTMLSelectElement | null;
      if (!status) return;
      status.value = "restock";
      applyFilters();
      table?.scrollIntoView({ block: "start" });
    });

  if (editForm)
    field<HTMLSelectElement>(editForm, "thresholdUnit")?.addEventListener(
      "change",
      (event) =>
        setThresholdField(
          (event.target as HTMLSelectElement).value as MassUnit,
        ),
    );

  // Restock / recount form
  adjustForm?.addEventListener("input", (event) => {
    if ((event.target as HTMLElement).getAttribute("name") === "reason")
      reasonTouched = true;
    updateAdjust();
  });
  adjustForm?.addEventListener("change", updateAdjust);
  field<HTMLInputElement>(adjustForm ?? section, "reason")?.addEventListener(
    "focus",
    (event) => (event.target as HTMLInputElement).select(),
  );
  adjustForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saveBtn?.disabled) return;
    const data = new FormData(adjustForm);
    const key = String(data.get("supplyKey") || "");
    const action = supplyAction(String(data.get("action") || "restock"));
    if (!action) return;
    const movementType =
      action.value === "restock"
        ? "restock"
        : action.value === "waste"
          ? "waste"
          : "correction";
    const costRaw = String(data.get("cost") || "").trim();
    const res = await api(
      `/api/admin/supplies/${encodeURIComponent(key)}/adjustments`,
      "POST",
      {
        operationId: crypto.randomUUID(),
        expectedRevision: Number(data.get("expectedRevision") || 1),
        movementType,
        direction: action.sign > 0 ? "add" : "subtract",
        quantity: Number(data.get("quantity") || 0),
        unit: String(data.get("unit") || "oz"),
        reason: String(data.get("reason") || "").trim(),
        // The server column is named unit_cost_minor; the form's value is the total paid.
        ...(movementType === "restock" && costRaw
          ? { unitCostMinor: Math.round(Number(costRaw) * 100) }
          : {}),
      },
    );
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not update supply.",
        true,
      );
    restoreSheet();
    goToSupply(key, "adjusted");
  });

  // Details form
  editForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const supply = current();
    if (!supply) return;
    const data = new FormData(editForm);
    const input = String(data.get("threshold") || "").trim();
    const unit = String(data.get("thresholdUnit") || "oz");
    const unchanged =
      input === editBaseline.value && unit === editBaseline.unit;
    const res = await api(
      `/api/admin/supplies/${encodeURIComponent(supply.key)}`,
      "PUT",
      {
        operationId: crypto.randomUUID(),
        expectedRevision: supply.revision,
        action: "save",
        supply: {
          name: String(data.get("name") || "").trim(),
          category: supply.category,
          preferredUnit: supply.preferredUnit,
          // An untouched threshold is resent exactly so display rounding never changes it.
          reorderThreshold: unchanged
            ? { quantity: String(supply.reorderThresholdMg / 1000), unit: "g" }
            : { quantity: Number(input || 0), unit },
          notes: String(data.get("notes") || "").trim(),
        },
      },
    );
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not save supply details.",
        true,
      );
    goToSupply(supply.key, "edited");
  });

  const setArchived = async (supplyKey: string, archive: boolean) => {
    const supply = supplies.find((s) => s.key === supplyKey);
    if (!supply) return;
    const res = await api(
      `/api/admin/supplies/${encodeURIComponent(supply.key)}`,
      "PUT",
      {
        operationId: crypto.randomUUID(),
        expectedRevision: supply.revision,
        action: archive ? "archive" : "restore",
      },
    );
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not update supply status.",
        true,
      );
    goToSupply(supply.key, archive ? "archived" : "restored");
  };
  archiveBtn?.addEventListener("click", async () => {
    const supply = current();
    if (!supply) return;
    if (
      supply.archived ||
      (await confirmDialog({
        title: `Archive ${supply.name}?`,
        message:
          "It leaves the active list. Its history stays, and you can undo this right after.",
        confirmLabel: "Archive supply",
        tone: "danger",
        returnFocus: archiveBtn,
      }))
    )
      await setArchived(supply.key, !supply.archived);
  });
  section
    .querySelector<HTMLButtonElement>("[data-maker-undo-archive]")
    ?.addEventListener("click", (event) => {
      const key = (event.currentTarget as HTMLElement).dataset.makerUndoArchive;
      if (key) void setArchived(key, false);
    });

  if (selectedKey) selectSupply(selectedKey);
  else updateAdjust();
  applyFilters();

  // The flag only drives the one-time confirmation; drop it so a reload does not repeat it.
  const url = new URL(window.location.href);
  if (url.searchParams.has("saved")) {
    url.searchParams.delete("saved");
    window.history.replaceState(null, "", url);
  }

  section.addEventListener("maker:unit", () => {
    const unit = getUnit();
    if (adjustForm) field<HTMLSelectElement>(adjustForm, "unit")!.value = unit;
    if (current()) {
      setThresholdField(unit);
      renderBalance();
      updateAdjust();
    }
  });
}
