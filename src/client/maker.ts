import { formatDualMass, toMilligrams, type MassUnit } from "../domain/mass.ts";
import type { MakerWorkspace } from "../server/inventory/maker.ts";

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

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function initMaker(section: HTMLElement) {
  const state = JSON.parse(
    section.dataset.makerState || "{}",
  ) as MakerWorkspace;
  const view = section.dataset.makerView || "";
  const productKey = section.dataset.productKey || "";
  const statusEl = section.querySelector<HTMLElement>("[data-maker-status]");
  let unit: "oz" | "g" = "oz";

  const showStatus = (message: string, isError = false) => {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.hidden = false;
    statusEl.dataset.state = isError ? "error" : "ok";
    statusEl.focus();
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
        applyMassUnits();
      });
    });

  if (view === "supplies") initSupplies(section, state, showStatus, () => unit);
  if (view === "batches") initBatches(section, state, showStatus, () => unit);
  if (view === "sales") initSales(section, state, showStatus);
  if (view === "recipe") initRecipe(section, state, productKey, showStatus);
  if (view === "assistant") initAssistant(section, showStatus);
}

function initSupplies(
  section: HTMLElement,
  state: MakerWorkspace,
  showStatus: (message: string, isError?: boolean) => void,
  getUnit: () => "oz" | "g",
) {
  const mobileQuery = window.matchMedia("(max-width: 980px)");
  const sheet = section.querySelector<HTMLDialogElement>("[data-maker-sheet]");
  const sheetBody = section.querySelector<HTMLElement>(
    "[data-maker-sheet-body]",
  );
  const sheetTitle = section.querySelector<HTMLElement>("#maker-sheet-title");
  const host = section.querySelector<HTMLElement>(
    "[data-supply-inspector-host]",
  );
  const inspector = section.querySelector<HTMLElement>(
    "[data-supply-inspector]",
  );
  let selectedKey =
    section.querySelector<HTMLInputElement>(
      'form[data-maker-form="adjust-supply"] input[name="supplyKey"]',
    )?.value ||
    state.supplies.find((s) => !s.archived)?.key ||
    "";

  const restoreSheet = () => {
    if (host && inspector && inspector.parentElement !== host) {
      host.appendChild(inspector);
    }
    if (sheet?.open) sheet.close();
  };

  section
    .querySelector<HTMLButtonElement>("[data-close-maker-sheet]")
    ?.addEventListener("click", restoreSheet);
  sheet?.addEventListener("cancel", restoreSheet);
  mobileQuery.addEventListener("change", (e) => {
    if (!e.matches) restoreSheet();
  });

  const adjustForm = section.querySelector<HTMLFormElement>(
    'form[data-maker-form="adjust-supply"]',
  );
  const previewEl = section.querySelector<HTMLElement>(
    "[data-supply-adjust-preview]",
  );
  const editForm = section.querySelector<HTMLFormElement>(
    'form[data-maker-form="edit-supply"]',
  );
  const archiveBtn = section.querySelector<HTMLButtonElement>(
    "[data-maker-archive]",
  );

  const updateAdjustPreview = () => {
    const supply = state.supplies.find((s) => s.key === selectedKey);
    if (!supply || !adjustForm || !previewEl) return;
    const data = new FormData(adjustForm);
    const action = String(data.get("action") || "restock");
    const qty = Number(data.get("quantity") || 0);
    const u = String(data.get("unit") || "oz") as MassUnit;
    if (!Number.isFinite(qty) || qty <= 0) {
      previewEl.textContent =
        "Enter a positive quantity to preview the new balance.";
      return;
    }
    const mg = toMilligrams(qty, u);
    const sign = action === "restock" || action === "correction-add" ? 1 : -1;
    const after = supply.onHandMg + sign * mg;
    const primary = getUnit();
    const beforeFmt = formatDualMass(supply.onHandMg, primary);
    const afterFmt = formatDualMass(after, primary);
    if (after < 0) {
      previewEl.dataset.state = "error";
      previewEl.textContent = `Blocked: ${beforeFmt.main} cannot be reduced below zero (${afterFmt.main}).`;
    } else {
      previewEl.dataset.state = "ok";
      previewEl.textContent = `Preview: ${beforeFmt.main} (${beforeFmt.sub}) → ${afterFmt.main} (${afterFmt.sub})`;
    }
  };

  const selectSupply = (key: string, openSheet = false) => {
    const supply = state.supplies.find((s) => s.key === key);
    if (!supply || !inspector) return;
    selectedKey = supply.key;
    inspector.hidden = false;
    section
      .querySelectorAll<HTMLElement>("[data-supply-row]")
      .forEach((row) => {
        row.classList.toggle("is-selected", row.dataset.supplyRow === key);
      });
    const revEl = section.querySelector<HTMLElement>("[data-supply-revision]");
    const nameEl = section.querySelector<HTMLElement>("[data-supply-name]");
    const keyEl = section.querySelector<HTMLElement>("[data-supply-key]");
    const balEl = section.querySelector<HTMLElement>("[data-supply-balance]");
    if (revEl) revEl.textContent = `Raw supply · Rev ${supply.revision}`;
    if (nameEl) nameEl.textContent = supply.name;
    if (keyEl) keyEl.textContent = supply.key;
    if (balEl) {
      const fmt = formatDualMass(supply.onHandMg, getUnit());
      balEl.innerHTML = `<strong>${escapeHtml(fmt.main)}</strong> on hand <span class="muted">(${escapeHtml(fmt.sub)})</span>`;
    }
    if (adjustForm) {
      (adjustForm.elements.namedItem("supplyKey") as HTMLInputElement).value =
        supply.key;
      (
        adjustForm.elements.namedItem("expectedRevision") as HTMLInputElement
      ).value = String(supply.revision);
    }
    if (editForm) {
      (editForm.elements.namedItem("name") as HTMLInputElement).value =
        supply.name;
      (editForm.elements.namedItem("threshold") as HTMLInputElement).value =
        String(Number((supply.reorderThresholdMg / 28349.523125).toFixed(2)));
      (editForm.elements.namedItem("notes") as HTMLTextAreaElement).value =
        supply.notes;
    }
    if (archiveBtn) {
      archiveBtn.textContent = supply.archived
        ? "Restore supply"
        : "Archive supply";
    }
    updateAdjustPreview();
    if (openSheet && mobileQuery.matches && sheet && sheetBody) {
      if (sheetTitle) sheetTitle.textContent = supply.name;
      sheetBody.appendChild(inspector);
      if (!sheet.open) sheet.showModal();
    }
  };

  section.querySelectorAll<HTMLElement>("[data-supply-row]").forEach((row) => {
    row.addEventListener("click", () =>
      selectSupply(row.dataset.supplyRow || "", true),
    );
  });
  section
    .querySelectorAll<HTMLButtonElement>("[data-inspect-supply]")
    .forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        selectSupply(btn.dataset.inspectSupply || "", true);
      });
    });

  const filtersForm = section.querySelector<HTMLFormElement>(
    "[data-maker-filters]",
  );
  const applyFilters = () => {
    if (!filtersForm) return;
    const data = new FormData(filtersForm);
    const query = String(data.get("search") || "")
      .trim()
      .toLowerCase();
    const category = String(data.get("category") || "all");
    const status = String(data.get("status") || "all");
    section
      .querySelectorAll<HTMLElement>("[data-supply-row]")
      .forEach((row) => {
        const supply = state.supplies.find(
          (s) => s.key === row.dataset.supplyRow,
        );
        if (!supply) return;
        const matchesStatus =
          status === "archived"
            ? supply.archived
            : !supply.archived &&
              (status === "all" ||
                (status === "low" &&
                  supply.onHandMg <= supply.reorderThresholdMg) ||
                (status === "out" && supply.onHandMg === 0));
        const matchesCat = category === "all" || supply.category === category;
        const matchesQuery =
          !query ||
          `${supply.name} ${supply.key}`.toLowerCase().includes(query);
        row.hidden = !(matchesStatus && matchesCat && matchesQuery);
      });
  };
  filtersForm?.addEventListener("input", applyFilters);
  filtersForm?.addEventListener("change", applyFilters);

  adjustForm?.addEventListener("input", updateAdjustPreview);
  adjustForm?.addEventListener("change", updateAdjustPreview);
  updateAdjustPreview();

  section
    .querySelector<HTMLFormElement>('form[data-maker-form="create-supply"]')
    ?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const form = e.currentTarget as HTMLFormElement;
      const data = new FormData(form);
      const unit = String(data.get("unit") || "oz");
      const opening = Number(data.get("opening") || 0);
      const payload = {
        operationId: crypto.randomUUID(),
        supply: {
          key: String(data.get("key") || "").trim(),
          name: String(data.get("name") || "").trim(),
          category: String(data.get("category") || "oil"),
          preferredUnit: unit,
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
                reason: String(
                  data.get("reason") || "Initial scale weigh-in",
                ).trim(),
              },
            }
          : {}),
      };
      const res = await api("/api/admin/supplies", "POST", payload);
      if (!res.ok)
        return showStatus(
          res.data.error?.message || "Could not create supply.",
          true,
        );
      showStatus("Supply saved. Reloading balances…");
      window.location.assign(
        `/inventory/supplies?supply=${encodeURIComponent(payload.supply.key)}`,
      );
    });

  adjustForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = new FormData(adjustForm);
    const key = String(data.get("supplyKey") || "");
    const action = String(data.get("action") || "restock");
    const movementType =
      action === "restock"
        ? "restock"
        : action === "waste"
          ? "waste"
          : "correction";
    const direction =
      action === "restock" || action === "correction-add" ? "add" : "subtract";
    const costRaw = String(data.get("cost") || "").trim();
    const payload = {
      operationId: crypto.randomUUID(),
      expectedRevision: Number(data.get("expectedRevision") || 1),
      movementType,
      direction,
      quantity: Number(data.get("quantity") || 0),
      unit: String(data.get("unit") || "oz"),
      reason: String(data.get("reason") || "").trim(),
      ...(costRaw ? { unitCostMinor: Math.round(Number(costRaw) * 100) } : {}),
    };
    const res = await api(
      `/api/admin/supplies/${encodeURIComponent(key)}/adjustments`,
      "POST",
      payload,
    );
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not update supply.",
        true,
      );
    restoreSheet();
    showStatus("Supply balance updated. Reloading…");
    window.location.assign(
      `/inventory/supplies?supply=${encodeURIComponent(key)}`,
    );
  });

  editForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const supply = state.supplies.find((s) => s.key === selectedKey);
    if (!supply) return;
    const data = new FormData(editForm);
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
          reorderThreshold: {
            quantity: Number(data.get("threshold") || 0),
            unit: "oz",
          },
          notes: String(data.get("notes") || "").trim(),
        },
      },
    );
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not save supply details.",
        true,
      );
    window.location.assign(
      `/inventory/supplies?supply=${encodeURIComponent(supply.key)}`,
    );
  });

  archiveBtn?.addEventListener("click", async () => {
    const supply = state.supplies.find((s) => s.key === selectedKey);
    if (!supply) return;
    const res = await api(
      `/api/admin/supplies/${encodeURIComponent(supply.key)}`,
      "PUT",
      {
        operationId: crypto.randomUUID(),
        expectedRevision: supply.revision,
        action: supply.archived ? "restore" : "archive",
      },
    );
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not update supply status.",
        true,
      );
    window.location.reload();
  });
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
  const capPill = section.querySelector<HTMLElement>("[data-batch-capacity]");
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
        capPill.textContent = `${recipe.capacity.maxLoaves} loaves ready${limiter ? ` (${limiter})` : ""}`;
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
          return `<div class="item-card"><div class="item-card-top"><strong>${escapeHtml(d.supplyName)}</strong><span class="stock-badge" data-state="${d.shortageMg > 0 ? "out" : d.lowStockAfter ? "low" : "in"}">${status}</span></div><div class="item-card-meta"><span>Before: ${escapeHtml(before.main)}</span><span>Deduct: −${escapeHtml(deduct.main)}</span><span>After: ${escapeHtml(after.main)}</span>${d.shortageMg > 0 ? `<a href="/inventory/supplies?supply=${encodeURIComponent(d.supplyKey)}">Restock →</a>` : ""}</div></div>`;
        })
        .join("");
    }
    if (noticeEl) {
      if (res.data.canCommit) {
        noticeEl.dataset.state = "ok";
        noticeEl.textContent =
          "All raw supplies cover this batch. Confirm below to record deductions and finished bars.";
      } else {
        noticeEl.dataset.state = "error";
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

function initSales(
  section: HTMLElement,
  state: MakerWorkspace,
  showStatus: (message: string, isError?: boolean) => void,
) {
  const form = section.querySelector<HTMLFormElement>(
    'form[data-maker-form="sale"]',
  );
  const aiBox = section.querySelector<HTMLElement>("[data-sales-ai]");
  const photoField = section.querySelector<HTMLElement>(
    "[data-sale-photo-field]",
  );
  const noticeEl = section.querySelector<HTMLElement>("[data-sale-notice]");
  const previewEl = section.querySelector<HTMLElement>("[data-sale-preview]");
  const confirmBtn = section.querySelector<HTMLButtonElement>(
    "[data-confirm-sale]",
  );
  let sourceType: "manual" | "ai_text" | "ai_photo" = "manual";
  let lastPayload: Record<string, unknown> | null = null;

  const salesHost = section.closest<HTMLElement>(".sales-maker-host");
  const loyaltyBox = salesHost?.querySelector<HTMLElement>(
    "[data-stand-sale-loyalty-box]",
  );
  const customerEmailField = salesHost?.querySelector<HTMLElement>(
    "[data-stand-sale-customer-email-field]",
  );
  if (
    form &&
    noticeEl &&
    customerEmailField &&
    !form.contains(customerEmailField)
  ) {
    noticeEl.before(customerEmailField);
    if (loyaltyBox) loyaltyBox.hidden = true;
  }
  const customerEmailInput =
    form?.querySelector<HTMLInputElement>('input[name="customerEmail"]') ??
    salesHost?.querySelector<HTMLInputElement>(
      'input[name="customerEmail"][data-stand-sale-customer-email]',
    ) ??
    null;

  section
    .querySelectorAll<HTMLButtonElement>("[data-sale-mode]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset.saleMode || "manual";
        section
          .querySelectorAll<HTMLButtonElement>("[data-sale-mode]")
          .forEach((b) => {
            b.setAttribute("aria-pressed", String(b === btn));
          });
        if (aiBox) aiBox.hidden = mode === "manual";
        if (photoField) photoField.hidden = mode !== "ai-photo";
        sourceType =
          mode === "ai-photo"
            ? "ai_photo"
            : mode === "ai-text"
              ? "ai_text"
              : "manual";
      });
    });

  section
    .querySelector<HTMLInputElement>("[data-sale-search]")
    ?.addEventListener("input", (e) => {
      const q = (e.currentTarget as HTMLInputElement).value
        .trim()
        .toLowerCase();
      section
        .querySelectorAll<HTMLElement>("[data-sale-variant]")
        .forEach((card) => {
          card.hidden = Boolean(
            q && !card.textContent?.toLowerCase().includes(q),
          );
        });
    });

  section.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const card = btn.closest<HTMLElement>("[data-sale-variant]");
      const input = card?.querySelector<HTMLInputElement>(
        "input[type='number']",
      );
      if (!input) return;
      const next = Math.max(
        0,
        Math.min(
          10000,
          Number(input.value || 0) + Number(btn.dataset.step || 0),
        ),
      );
      input.value = String(next);
      if (confirmBtn) confirmBtn.disabled = true;
    });
  });

  const buildPayload = () => {
    if (!form) return null;
    const data = new FormData(form);
    const customerEmail = (
      customerEmailInput?.value ?? String(data.get("customerEmail") || "")
    ).trim();
    const lines = state.variants
      .map((v) => ({
        variantKey: v.key,
        quantity: Number(data.get(v.key) || 0),
      }))
      .filter((l) => l.quantity > 0);
    return {
      locationKey: String(data.get("locationKey") || ""),
      channel: String(data.get("channel") || "farm_stand"),
      saleDate: String(data.get("saleDate") || ""),
      sourceType,
      notes: String(data.get("notes") || "").trim(),
      ...(customerEmail ? { customerEmail } : {}),
      lines,
    };
  };

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = buildPayload();
    if (!payload || !payload.lines.length) {
      return showStatus("Add at least one sold bar before previewing.", true);
    }
    const res = await api<{
      canCommit: boolean;
      lines: {
        variantKey: string;
        title: string;
        label: string;
        quantity: number;
        beforeSellable: number;
        afterSellable: number;
        held: number;
        committed: number;
        unavailable: number;
        shortage: number;
        levelRevision: number;
      }[];
    }>("/api/admin/sales/stand/preview", "POST", {
      locationKey: payload.locationKey,
      lines: payload.lines,
    });
    if (!res.ok) {
      if (confirmBtn) confirmBtn.disabled = true;
      return showStatus(
        res.data.error?.message || "Could not preview stand sale.",
        true,
      );
    }
    if (previewEl) {
      previewEl.innerHTML = res.data.lines
        .map(
          (l) =>
            `<div class="item-card"><div class="item-card-top"><strong>${escapeHtml(l.title)} · ${escapeHtml(l.label)}</strong><span class="stock-badge" data-state="${l.shortage > 0 ? "out" : "in"}">${l.shortage > 0 ? `Short ${l.shortage}` : `−${l.quantity} bars`}</span></div><div class="item-card-meta"><span>Sellable: ${l.beforeSellable} → ${l.afterSellable}</span>${l.held + l.committed + l.unavailable > 0 ? `<span>Protected: ${l.held} held · ${l.committed} paid · ${l.unavailable} curing</span>` : ""}</div></div>`,
        )
        .join("");
    }
    if (noticeEl) {
      noticeEl.dataset.state = res.data.canCommit ? "ok" : "error";
      noticeEl.textContent = res.data.canCommit
        ? "Sellable stock covers every line. Confirm below to record the stand sale."
        : "Requested quantity exceeds sellable stock. Reserved, paid, and curing units stay protected.";
    }
    lastPayload = res.data.canCommit
      ? {
          ...payload,
          lines: res.data.lines.map((l) => ({
            variantKey: l.variantKey,
            quantity: l.quantity,
            expectedRevision: l.levelRevision,
          })),
        }
      : null;
    if (confirmBtn) confirmBtn.disabled = !res.data.canCommit;
  });

  confirmBtn?.addEventListener("click", async () => {
    if (!lastPayload) return;
    const customerEmail = (customerEmailInput?.value ?? "").trim();
    const body: Record<string, unknown> = {
      operationId: crypto.randomUUID(),
      ...lastPayload,
    };
    if (customerEmail) {
      body["customerEmail"] = customerEmail;
    } else {
      delete body["customerEmail"];
    }
    const res = await api<{
      loyalty?: { status?: string; pointsAwarded?: number };
    }>("/api/admin/sales/stand", "POST", body);
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not record stand sale.",
        true,
      );
    const awarded = res.data.loyalty?.pointsAwarded ?? 0;
    showStatus(
      awarded > 0
        ? `Stand sale recorded (+${awarded} Hive Points credited). Reloading…`
        : "Stand sale recorded. Reloading…",
    );
    window.location.reload();
  });

  section
    .querySelector<HTMLButtonElement>("[data-extract-sale]")
    ?.addEventListener("click", async () => {
      const text =
        section
          .querySelector<HTMLTextAreaElement>("[data-sale-ai-text]")
          ?.value.trim() || "";
      const file =
        section.querySelector<HTMLInputElement>("[data-sale-photo]")
          ?.files?.[0];
      const reviewEl = section.querySelector<HTMLElement>(
        "[data-sale-ai-review]",
      );
      let endpoint = "/api/admin/ai/extract";
      let body: Record<string, unknown> = { kind: "sale", text };
      if (sourceType === "ai_photo" && file) {
        const buf = await file.arrayBuffer();
        const bytes = new Uint8Array(buf);
        let binary = "";
        for (const b of bytes) binary += String.fromCharCode(b);
        endpoint = "/api/admin/ai/tally-photo";
        body = { kind: "sale", text, imageBase64: btoa(binary) };
      }
      const res = await api<{
        draft?: {
          summary: string;
          lines: {
            raw: string;
            variantKey?: string;
            quantity: number;
            ambiguous?: boolean;
          }[];
          warnings: string[];
        };
      }>(endpoint, "POST", body);
      if (!res.ok || !res.data.draft) {
        return showStatus(
          res.data.error?.message || "AI draft extraction failed.",
          true,
        );
      }
      if (reviewEl) {
        reviewEl.innerHTML = res.data.draft.lines
          .map(
            (l) =>
              `<div class="item-card"><div class="item-card-top"><strong>${escapeHtml(l.raw)}</strong><span class="pill">${l.quantity} bars</span></div><p class="muted">${l.ambiguous || !l.variantKey ? "Ambiguous — select exact bar/mold below before previewing." : `Matched ${escapeHtml(l.variantKey)}`}</p></div>`,
          )
          .join("");
      }
      for (const line of res.data.draft.lines) {
        if (line.variantKey && !line.ambiguous && form) {
          const input = form.elements.namedItem(
            line.variantKey,
          ) as HTMLInputElement | null;
          if (input) input.value = String(line.quantity);
        }
      }
      showStatus(
        "AI draft extracted. Review quantities and preview stock impact before confirming.",
      );
    });
}

function initRecipe(
  section: HTMLElement,
  state: MakerWorkspace,
  productKey: string,
  showStatus: (message: string, isError?: boolean) => void,
) {
  const form = section.querySelector<HTMLFormElement>(
    'form[data-maker-form="recipe"]',
  );
  if (!form) return;

  const updateBreakdowns = () => {
    const yieldBars = Math.max(
      1,
      Number(
        (form.elements.namedItem("yield") as HTMLInputElement).value || 10,
      ),
    );
    form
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
          out.textContent = "Not used in this recipe";
          return;
        }
        const loafMg = toMilligrams(qty, u);
        const barMg = Math.round(loafMg / yieldBars);
        const loafFmt = formatDualMass(loafMg, u === "g" ? "g" : "oz");
        const barFmt = formatDualMass(barMg, u === "g" ? "g" : "oz");
        out.textContent = `Per loaf: ${loafFmt.main} (${loafFmt.sub}) · Per bar: ${barFmt.main} (${barFmt.sub})`;
      });
  };
  form.addEventListener("input", updateBreakdowns);
  form.addEventListener("change", updateBreakdowns);
  updateBreakdowns();

  form
    .querySelector<HTMLButtonElement>("[data-suggest-label]")
    ?.addEventListener("click", () => {
      const items = [
        ...form.querySelectorAll<HTMLElement>("[data-recipe-supply]"),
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
      const out = form.querySelector<HTMLElement>("[data-label-suggestion]");
      if (out) {
        out.hidden = false;
        out.textContent = items.length
          ? `Suggested descending-weight public label: ${items.map((i) => i.name).join(", ")}`
          : "Enter at least one ingredient quantity first.";
      }
    });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const expectedRevision = Number(form.dataset.revision || 0);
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
      ...form.querySelectorAll<HTMLElement>("[data-recipe-supply]"),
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
      ...form.querySelectorAll<HTMLInputElement>("[data-equivalent-variant]"),
    ].map((input) => ({
      variantKey: input.dataset.equivalentVariant || "",
      recipeBarEquivalent: Number(input.value || 1),
    }));
    const res = await api(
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
    if (!res.ok)
      return showStatus(
        res.data.error?.message || "Could not save recipe.",
        true,
      );
    showStatus("Private recipe saved. Reloading…");
    window.location.reload();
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
        )}<p><a class="btn" href="${res.data.draft.kind === "batch" ? "/inventory/batches" : "/inventory/products/new"}">Open in ${res.data.draft.kind === "batch" ? "Batches" : "Product editor"} →</a></p>`;
    }
    showStatus("Draft ready for human review.");
  });
}
