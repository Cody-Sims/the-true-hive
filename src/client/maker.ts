import { formatDualMass, toMilligrams, type MassUnit } from "../domain/mass.ts";
import type { MakerWorkspace } from "../server/inventory/maker.ts";
import { initStandSales } from "./stand-sales.ts";
import { MASS_UNIT_STORAGE_KEY } from "../domain/supply-catalog.ts";
import { badgeHtml } from "./maker-ui.ts";
import { initSupplies, initSupplyCreate } from "./maker-supplies.ts";
import { initRecipeMapping } from "./recipe-mapping.ts";

const root = document.querySelector<HTMLElement>("[data-maker-state]");
if (root) initMaker(root);

function csrfToken() {
  return (
    document
      .querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
      ?.content?.trim() ?? ""
  );
}

async function api<T = Record<string, unknown>>(
  url: string,
  method: "GET" | "POST" | "PUT" | "DELETE",
  body?: unknown,
): Promise<{
  ok: boolean;
  status: number;
  data: T & {
    error?: {
      code?: string;
      message?: string;
      details?: Record<string, unknown>;
    };
  };
}> {
  const response = await fetch(url, {
    method,
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(method !== "GET" ? { "x-csrf-token": csrfToken() } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: {
      code?: string;
      message?: string;
      details?: Record<string, unknown>;
    };
  };
  return { ok: response.ok, status: response.status, data };
}

function readStoredUnit(): "oz" | "g" {
  try {
    return localStorage.getItem(MASS_UNIT_STORAGE_KEY) === "g" ? "g" : "oz";
  } catch {
    return "oz";
  }
}
function storeUnit(unit: "oz" | "g") {
  try {
    localStorage.setItem(MASS_UNIT_STORAGE_KEY, unit);
  } catch {
    // Private browsing: the choice just lasts for this page.
  }
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function initMaker(section: HTMLElement) {
  // Each view receives only the slice of the workspace its script needs.
  const state = JSON.parse(
    section.dataset.makerState || "{}",
  ) as MakerWorkspace;
  const view = section.dataset.makerView || "";
  const productKey = section.dataset.productKey || "";
  const statusEl = section.querySelector<HTMLElement>("[data-maker-status]");
  const alertEl = section.querySelector<HTMLElement>("[data-maker-alert]");
  let unit: "oz" | "g" = readStoredUnit();

  // Success is announced by the polite live region without moving focus;
  // only an error takes focus so it is read and visible straight away.
  const showStatus = (message: string, isError = false) => {
    // An open modal sheet makes the rest of the page inert, so its errors show inside it.
    const sheetAlert = section.querySelector<HTMLElement>(
      "dialog[open] [data-maker-sheet-alert]",
    );
    const [shown, other] = isError
      ? [sheetAlert ?? alertEl, statusEl]
      : [statusEl, alertEl];
    if (!shown) return;
    if (other) other.textContent = "";
    shown.textContent = message;
    shown.dataset.tone = isError ? "bad" : "ok";
    if (isError) shown.focus();
  };

  const applyMassUnits = () => {
    section.querySelectorAll<HTMLElement>("[data-mass-main]").forEach((el) => {
      const mg = Number(el.dataset.massMain || 0);
      el.textContent = formatDualMass(mg, unit).main;
    });
    section.querySelectorAll<HTMLElement>("[data-mass-sub]").forEach((el) => {
      const mg = Number(el.dataset.massSub || 0);
      el.textContent = formatDualMass(mg, unit).sub;
    });
    section
      .querySelectorAll<HTMLButtonElement>("[data-maker-unit]")
      .forEach((btn) => {
        btn.setAttribute(
          "aria-pressed",
          String(btn.dataset.makerUnit === unit),
        );
      });
  };

  section
    .querySelectorAll<HTMLButtonElement>("[data-maker-unit]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        unit = btn.dataset.makerUnit === "g" ? "g" : "oz";
        storeUnit(unit);
        applyMassUnits();
        section.dispatchEvent(new CustomEvent("maker:unit"));
      });
    });
  applyMassUnits();

  const supplyContext = {
    section,
    state,
    showStatus,
    getUnit: () => unit,
    api,
  };
  if (view === "supplies") initSupplies(supplyContext);
  if (view === "supply-new") initSupplyCreate(supplyContext);
  if (view === "batches") initBatches(section, state, showStatus, () => unit);
  if (view === "sales") initStandSales(section, state, showStatus);
  if (view === "recipe") initRecipe(section, state, productKey, showStatus);
  if (view === "assistant") initAssistant(section, showStatus);
}

function initBatches(
  section: HTMLElement,
  state: MakerWorkspace,
  showStatus: (message: string, isError?: boolean) => void,
  getUnit: () => "oz" | "g",
) {
  const form = section.querySelector<HTMLFormElement>(
    'form[data-maker-form="batch"]',
  );
  const outputsHost = section.querySelector<HTMLElement>(
    "[data-batch-outputs]",
  );
  const capPill = section.querySelector<HTMLElement>(
    "[data-batch-capacity] .inventory-badge-text",
  );
  const noticeEl = section.querySelector<HTMLElement>("[data-batch-notice]");
  const previewEl = section.querySelector<HTMLElement>("[data-batch-preview]");
  const confirmBtn = section.querySelector<HTMLButtonElement>(
    "[data-confirm-batch]",
  );
  if (!form || !outputsHost) return;

  let lastPreviewPayload: Record<string, unknown> | null = null;

  const productSelect = form.elements.namedItem(
    "productKey",
  ) as HTMLSelectElement;
  const loavesInput = form.elements.namedItem("loaves") as HTMLInputElement;
  const yieldInput = form.elements.namedItem("yield") as HTMLInputElement;

  const syncProduct = () => {
    const productKey = productSelect.value;
    const recipe = state.recipes.find((r) => r.productKey === productKey);
    const variants = state.variants.filter((v) => v.productKey === productKey);
    const yieldBars = recipe?.yieldBarsPerLoaf ?? 10;
    yieldInput.value = String(yieldBars);
    if (capPill) {
      if (recipe) {
        const limiter = state.supplies.find(
          (s) => s.key === recipe.capacity.limitingSupplyKey,
        )?.name;
        capPill.textContent = `${recipe.capacity.maxLoaves} loaves ready${limiter ? `, limited by ${limiter}` : ""}`;
      } else {
        capPill.textContent = "No recipe mapped";
      }
    }
    const totalBars = Math.max(
      1,
      Math.round(Number(loavesInput.value || 1) * yieldBars),
    );
    outputsHost.innerHTML = variants
      .map(
        (v, idx) =>
          `<label class="f"><span>${escapeHtml(v.label)} bars</span><input type="number" min="0" max="10000" data-output-variant="${escapeHtml(v.key)}" value="${idx === 0 ? totalBars : 0}" required /></label>`,
      )
      .join("");
    if (confirmBtn) confirmBtn.disabled = true;
    lastPreviewPayload = null;
  };

  productSelect.addEventListener("change", syncProduct);
  loavesInput.addEventListener("change", syncProduct);
  syncProduct();

  const buildPayload = () => {
    const data = new FormData(form);
    const productKey = String(data.get("productKey") || "");
    const recipe = state.recipes.find((r) => r.productKey === productKey);
    const outputs = [
      ...outputsHost.querySelectorAll<HTMLInputElement>(
        "[data-output-variant]",
      ),
    ]
      .map((input) => ({
        variantKey: input.dataset.outputVariant || "",
        barsProduced: Number(input.value || 0),
      }))
      .filter((o) => o.barsProduced > 0);
    const curingEnabled = Boolean(data.get("curing"));
    const cureTargetDate = String(data.get("cureTargetDate") || "").trim();
    return {
      productKey,
      locationKey: String(data.get("locationKey") || ""),
      loavesCount: Number(data.get("loaves") || 0),
      barsPerLoaf: Number(data.get("yield") || 10),
      ...(recipe ? { expectedRecipeRevision: recipe.revision } : {}),
      outputs,
      curing: {
        enabled: curingEnabled,
        ...(curingEnabled && cureTargetDate ? { cureTargetDate } : {}),
      },
      notes: String(data.get("notes") || "").trim(),
    };
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = buildPayload();
    const res = await api<{
      canCommit: boolean;
      supplyDeductions: {
        supplyKey: string;
        supplyName: string;
        beforeMg: number;
        deductedMg: number;
        afterMg: number;
        shortageMg: number;
        lowStockAfter: boolean;
      }[];
      shortages: {
        supplyKey: string;
        supplyName: string;
        shortageMg: number;
      }[];
    }>("/api/admin/batches/preview", "POST", payload);
    if (!res.ok) {
      if (confirmBtn) confirmBtn.disabled = true;
      return showStatus(
        res.data.error?.message || "Could not preview batch.",
        true,
      );
    }
    const primary = getUnit();
    if (previewEl) {
      previewEl.innerHTML = res.data.supplyDeductions
        .map((d) => {
          const before = formatDualMass(d.beforeMg, primary);
          const deduct = formatDualMass(d.deductedMg, primary);
          const after = formatDualMass(d.afterMg, primary);
          const status =
            d.shortageMg > 0
              ? "Shortage"
              : d.lowStockAfter
                ? "Low after"
                : "OK";
          return `<div class="item-card"><div class="item-card-top"><strong>${escapeHtml(d.supplyName)}</strong>${badgeHtml(d.shortageMg > 0 ? "bad" : d.lowStockAfter ? "warn" : "ok", status)}</div><div class="item-card-meta"><span>Before: ${escapeHtml(before.main)}</span><span>Deduct: −${escapeHtml(deduct.main)}</span><span>After: ${escapeHtml(after.main)}</span>${d.shortageMg > 0 ? `<a href="/inventory/supplies?supply=${encodeURIComponent(d.supplyKey)}">Restock →</a>` : ""}</div></div>`;
        })
        .join("");
    }
    if (noticeEl) {
      if (res.data.canCommit) {
        noticeEl.dataset.tone = "ok";
        noticeEl.textContent =
          "All raw supplies cover this batch. Confirm below to record deductions and finished bars.";
      } else {
        noticeEl.dataset.tone = "bad";
        const names = res.data.shortages.map((s) => s.supplyName).join(", ");
        noticeEl.textContent = `Not enough supplies on hand (${names}). Restock before recording.`;
      }
    }
    lastPreviewPayload = res.data.canCommit ? payload : null;
    if (confirmBtn) confirmBtn.disabled = !res.data.canCommit;
  });

  confirmBtn?.addEventListener("click", async () => {
    if (!lastPreviewPayload) return;
    const res = await api("/api/admin/batches", "POST", {
      operationId: crypto.randomUUID(),
      ...lastPreviewPayload,
    });
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not record batch.",
        true,
      );
    showStatus("Batch recorded. Reloading…");
    window.location.reload();
  });

  section
    .querySelectorAll<HTMLFormElement>('form[data-maker-form="release"]')
    .forEach((relForm) => {
      relForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const batchId = relForm.dataset.batchId || "";
        const expectedRevision = Number(relForm.dataset.revision || 1);
        const reason = String(new FormData(relForm).get("reason") || "").trim();
        const variantReleases = [
          ...relForm.querySelectorAll<HTMLFieldSetElement>(
            "[data-release-variant]",
          ),
        ]
          .map((fs) => ({
            variantKey: fs.dataset.releaseVariant || "",
            releasedUnits: Number(
              fs.querySelector<HTMLInputElement>('input[name="release"]')
                ?.value || 0,
            ),
            discardedUnits: Number(
              fs.querySelector<HTMLInputElement>('input[name="discard"]')
                ?.value || 0,
            ),
          }))
          .filter((r) => r.releasedUnits > 0 || r.discardedUnits > 0);
        const res = await api(
          `/api/admin/batches/${encodeURIComponent(batchId)}/release`,
          "POST",
          {
            operationId: crypto.randomUUID(),
            expectedRevision,
            variantReleases,
            reason,
          },
        );
        if (!res.ok)
          return showStatus(
            res.data.error?.message || "Could not release curing batch.",
            true,
          );
        showStatus("Curing batch released. Reloading…");
        window.location.reload();
      });
    });
}

function initRecipe(
  section: HTMLElement,
  state: MakerWorkspace,
  productKey: string,
  showStatus: (message: string, isError?: boolean) => void,
) {
  const editor = section.querySelector<HTMLElement>(
    '[data-maker-form="recipe"]',
  );
  if (!editor) return;
  const ownerId = editor.dataset.recipeOwner;
  const form = ownerId ? document.getElementById(ownerId) : editor;
  if (!(form instanceof HTMLFormElement)) return;
  const save = editor.querySelector<HTMLButtonElement>("[data-recipe-save]");
  const capacity = section.querySelector<HTMLElement>("[data-recipe-capacity]");
  const productForm = ownerId
    ? editor.closest<HTMLFormElement>('form[data-admin-form="product"]')
    : null;
  let saving = false;
  let reloadRequired = false;

  initRecipeMapping(editor, state.supplies);
  const updateBreakdowns = () => {
    const yieldBars = Math.max(
      1,
      Number(
        (form.elements.namedItem("yield") as HTMLInputElement).value || 10,
      ),
    );
    editor
      .querySelectorAll<HTMLElement>("[data-recipe-supply]")
      .forEach((card) => {
        const qty = Number(
          card.querySelector<HTMLInputElement>('input[name="quantity"]')
            ?.value || 0,
        );
        const u = (card.querySelector<HTMLSelectElement>('select[name="unit"]')
          ?.value || "oz") as MassUnit;
        const out = card.querySelector<HTMLElement>("[data-recipe-breakdown]");
        if (!out) return;
        if (!Number.isFinite(qty) || qty <= 0) {
          out.hidden = true;
          return;
        }
        out.hidden = false;
        const loafMg = toMilligrams(qty, u);
        const barMg = Math.round(loafMg / yieldBars);
        const loafFmt = formatDualMass(loafMg, u === "g" ? "g" : "oz");
        const barFmt = formatDualMass(barMg, u === "g" ? "g" : "oz");
        out.textContent = `Per loaf: ${loafFmt.main} (${loafFmt.sub}) · Per bar: ${barFmt.main} (${barFmt.sub})`;
      });
  };
  editor.addEventListener("input", updateBreakdowns);
  editor.addEventListener("change", updateBreakdowns);
  updateBreakdowns();

  editor
    .querySelector<HTMLButtonElement>("[data-suggest-label]")
    ?.addEventListener("click", () => {
      const items = [
        ...editor.querySelectorAll<HTMLElement>("[data-recipe-supply]"),
      ]
        .map((card) => {
          const key = card.dataset.recipeSupply || "";
          const qty = Number(
            card.querySelector<HTMLInputElement>('input[name="quantity"]')
              ?.value || 0,
          );
          const u = (card.querySelector<HTMLSelectElement>(
            'select[name="unit"]',
          )?.value || "oz") as MassUnit;
          const name = state.supplies.find((s) => s.key === key)?.name || key;
          return { name, mg: qty > 0 ? toMilligrams(qty, u) : 0 };
        })
        .filter((i) => i.mg > 0)
        .sort((a, b) => b.mg - a.mg);
      const out = editor.querySelector<HTMLElement>("[data-label-suggestion]");
      if (out) {
        out.hidden = false;
        out.textContent = items.length
          ? `Suggested descending-weight public label: ${items.map((i) => i.name).join(", ")}`
          : "Enter at least one ingredient quantity first.";
      }
    });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (saving || reloadRequired) return;
    if (
      productForm &&
      ((productForm.dataset.phase ?? "idle") !== "idle" ||
        productForm.dataset.photoBlocked === "true")
    )
      return showStatus(
        "Finish the current product or photo operation before saving the recipe.",
        true,
      );
    const expectedRevision = Number(editor.dataset.revision || 0);
    const yieldBarsPerLoaf = Number(
      (form.elements.namedItem("yield") as HTMLInputElement).value || 10,
    );
    const standardBarOz = Number(
      (form.elements.namedItem("standardBarOz") as HTMLInputElement).value || 4,
    );
    const notes = (
      form.elements.namedItem("notes") as HTMLTextAreaElement
    ).value.trim();
    const ingredients = [
      ...editor.querySelectorAll<HTMLElement>("[data-recipe-supply]"),
    ]
      .map((card) => ({
        supplyKey: card.dataset.recipeSupply || "",
        quantity: Number(
          card.querySelector<HTMLInputElement>('input[name="quantity"]')
            ?.value || 0,
        ),
        unit:
          card.querySelector<HTMLSelectElement>('select[name="unit"]')?.value ||
          "oz",
      }))
      .filter((i) => i.quantity > 0);
    const variantEquivalents = [
      ...editor.querySelectorAll<HTMLInputElement>("[data-equivalent-variant]"),
    ].map((input) => ({
      variantKey: input.dataset.equivalentVariant || "",
      recipeBarEquivalent: Number(input.value || 1),
    }));
    saving = true;
    if (save) save.disabled = true;
    editor.setAttribute("aria-busy", "true");
    try {
      const res = await api<{
        recipe?: {
          productKey: string;
          revision: number;
          capacity: { maxLoaves: number; maxBars: number };
        };
      }>(
        `/api/admin/products/${encodeURIComponent(productKey)}/recipe`,
        "PUT",
        {
          operationId: crypto.randomUUID(),
          expectedRevision,
          recipe: {
            yieldBarsPerLoaf,
            standardBarWeight: { quantity: standardBarOz, unit: "oz" },
            notes,
            ingredients,
          },
          variantEquivalents,
        },
      );
      if (!res.ok) {
        if (res.status >= 500) throw new Error("Unverified recipe outcome");
        return showStatus(
          res.data.error?.message || "Could not save recipe.",
          true,
        );
      }
      const recipe = res.data.recipe;
      if (
        recipe?.productKey !== productKey ||
        !Number.isSafeInteger(recipe.revision) ||
        recipe.revision !== expectedRevision + 1 ||
        !Number.isSafeInteger(recipe.capacity?.maxLoaves) ||
        !Number.isSafeInteger(recipe.capacity?.maxBars)
      )
        throw new Error("Unverified recipe receipt");
      editor.dataset.revision = String(recipe.revision);
      if (capacity)
        capacity.textContent = `${recipe.capacity.maxLoaves} whole loaves / ${recipe.capacity.maxBars} bars possible from current supplies.`;
      showStatus("Private recipe saved.");
      if (!ownerId) window.location.reload();
    } catch {
      reloadRequired = true;
      showStatus(
        "Recipe save could not be verified. Reload and review the current recipe before saving again.",
        true,
      );
    } finally {
      saving = false;
      if (save) save.disabled = reloadRequired;
      editor.setAttribute("aria-busy", "false");
    }
  });
}

function initAssistant(
  section: HTMLElement,
  showStatus: (message: string, isError?: boolean) => void,
) {
  const form = section.querySelector<HTMLFormElement>(
    'form[data-maker-form="assistant"]',
  );
  const draftEl = section.querySelector<HTMLElement>("[data-assistant-draft]");
  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const res = await api<{
      draft?: {
        kind: string;
        summary: string;
        lines: {
          raw: string;
          quantity: number;
          unit?: string;
          ambiguous?: boolean;
        }[];
        warnings: string[];
      };
    }>("/api/admin/ai/extract", "POST", {
      kind: String(data.get("kind") || "batch"),
      text: String(data.get("text") || "").trim(),
    });
    if (!res.ok || !res.data.draft) {
      return showStatus(
        res.data.error?.message || "Could not generate draft.",
        true,
      );
    }
    if (draftEl) {
      draftEl.innerHTML = `<p><strong>${escapeHtml(res.data.draft.summary)}</strong></p>${res.data.draft.lines
        .map(
          (l) =>
            `<div class="item-card"><strong>${escapeHtml(l.raw)}</strong><span>${l.quantity}${l.unit ? ` ${escapeHtml(l.unit)}` : ""}</span>${l.ambiguous ? '<span class="pill pill-warn">Needs review</span>' : ""}</div>`,
        )
        .join(
          "",
        )}<p><a class="inventory-btn" data-variant="secondary" href="${res.data.draft.kind === "batch" ? "/inventory/batches" : "/inventory/products/new"}">Open in ${res.data.draft.kind === "batch" ? "Batches" : "Product editor"} →</a></p>`;
    }
    showStatus("Draft ready for human review.");
  });
}
