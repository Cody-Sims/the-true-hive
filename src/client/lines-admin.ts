import type {
  BaseRecipeTemplate,
  BaseRecipeTemplateIngredient,
} from "../domain/admin.ts";

function csrfToken(): string {
  return (
    document
      .querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
      ?.content?.trim() ?? ""
  );
}

export function slugifyLineKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function buildBaseRecipeTemplate(
  form: HTMLFormElement,
): BaseRecipeTemplate | null {
  const data = new FormData(form);
  const yieldRaw = String(data.get("templateYield") ?? "").trim();
  const barOzRaw = String(data.get("templateBarOz") ?? "").trim();
  const notesRaw = String(data.get("templateNotes") ?? "").trim();
  const rows = [
    ...form.querySelectorAll<HTMLElement>("[data-line-template-row]"),
  ];
  const ingredients: BaseRecipeTemplateIngredient[] = [];
  for (const row of rows) {
    const supplyKey = (
      row.querySelector<HTMLInputElement>('input[name="templateSupplyKey"]')
        ?.value ?? ""
    ).trim();
    const qtyRaw = (
      row.querySelector<HTMLInputElement>('input[name="templateQuantity"]')
        ?.value ?? ""
    ).trim();
    const unit =
      row.querySelector<HTMLSelectElement>('select[name="templateUnit"]')
        ?.value === "g"
        ? "g"
        : "oz";
    if (!supplyKey && !qtyRaw) continue;
    const quantity = Number(qtyRaw);
    if (!supplyKey || !Number.isFinite(quantity) || quantity <= 0) {
      throw new Error(
        "Each base-formula ingredient row needs a valid supply key and positive quantity.",
      );
    }
    ingredients.push({ supplyKey, quantity, unit });
  }
  const template: BaseRecipeTemplate = {};
  if (yieldRaw) {
    const parsed = Number(yieldRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 1000)
      throw new Error("Default bars per loaf must be a whole number 1–1000.");
    template.yieldBarsPerLoaf = parsed;
  }
  if (barOzRaw) {
    const parsed = Number(barOzRaw);
    if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1000)
      throw new Error("Standard bar weight must be a positive number.");
    template.standardBarOz = parsed;
  }
  if (notesRaw) template.notes = notesRaw;
  if (ingredients.length > 0) template.ingredients = ingredients;
  return Object.keys(template).length > 0 ? template : null;
}

export function buildLinePayload(form: HTMLFormElement) {
  const data = new FormData(form);
  const key = String(data.get("key") ?? "").trim();
  const slug = String(data.get("slug") ?? "").trim();
  const title = String(data.get("title") ?? "").trim();
  const displayOrder = Number(String(data.get("displayOrder") ?? "0").trim());
  if (!Number.isInteger(displayOrder) || displayOrder < 0)
    throw new Error("Display order must be a whole number >= 0.");
  const baseRecipeTemplate = buildBaseRecipeTemplate(form);
  return {
    key,
    slug,
    title,
    baseSummary: String(data.get("baseSummary") ?? "").trim(),
    baseDescription: String(data.get("baseDescription") ?? "").trim(),
    category: String(data.get("category") ?? "soap"),
    baseRecipeTemplate,
    displayOrder,
    active: data.has("active"),
    published: data.has("published"),
  };
}

export function applyBaseRecipeTemplateToForm(
  recipeForm: HTMLFormElement,
  template: BaseRecipeTemplate,
): { appliedCount: number; missingKeys: string[] } {
  if (template.yieldBarsPerLoaf !== undefined) {
    const yieldInput = recipeForm.elements.namedItem(
      "yield",
    ) as HTMLInputElement | null;
    if (yieldInput) yieldInput.value = String(template.yieldBarsPerLoaf);
  }
  if (template.standardBarOz !== undefined) {
    const barInput = recipeForm.elements.namedItem(
      "standardBarOz",
    ) as HTMLInputElement | null;
    if (barInput) barInput.value = String(template.standardBarOz);
  }
  if (template.notes) {
    const notesInput = recipeForm.elements.namedItem(
      "notes",
    ) as HTMLTextAreaElement | null;
    if (notesInput && !notesInput.value.trim()) {
      notesInput.value = template.notes;
    }
  }
  let appliedCount = 0;
  const missingKeys: string[] = [];
  for (const item of template.ingredients ?? []) {
    const card = [
      ...recipeForm.querySelectorAll<HTMLElement>("[data-recipe-supply]"),
    ].find((node) => node.dataset.recipeSupply === item.supplyKey);
    if (!card) {
      missingKeys.push(item.supplyKey);
      continue;
    }
    const qtyInput = card.querySelector<HTMLInputElement>(
      'input[name="quantity"]',
    );
    const unitSelect = card.querySelector<HTMLSelectElement>(
      'select[name="unit"]',
    );
    if (qtyInput) qtyInput.value = String(item.quantity);
    if (unitSelect) unitSelect.value = item.unit;
    appliedCount++;
  }
  recipeForm.dispatchEvent(new Event("input", { bubbles: true }));
  return { appliedCount, missingKeys };
}

async function apiRequest(
  path: string,
  method: "POST" | "PUT" | "DELETE",
  body: Record<string, unknown>,
) {
  const url = new URL(path, window.location.origin);
  if (
    url.origin !== window.location.origin ||
    !url.pathname.startsWith("/api/admin/lines")
  ) {
    throw new Error("Only same-origin soap line API requests are allowed.");
  }
  const csrf = csrfToken();
  if (!csrf)
    throw new Error("A signed session token is required. Sign in again.");
  const response = await fetch(url.href, {
    method,
    credentials: "same-origin",
    mode: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-csrf-token": csrf,
    },
    body: JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as {
    error?: { message?: string };
  };
  return { ok: response.ok, status: response.status, data };
}

function initLinesWorkspace() {
  const workspace = document.querySelector<HTMLElement>(
    "[data-lines-workspace]",
  );
  if (!workspace || workspace.dataset.linesReady === "true") return;
  workspace.dataset.linesReady = "true";

  const statusEl = workspace.querySelector<HTMLElement>("[data-lines-status]");
  const rowBlueprint = workspace.querySelector<HTMLTemplateElement>(
    "[data-line-template-row-blueprint]",
  );

  const setStatus = (message: string, isError = false) => {
    if (!statusEl) return;
    statusEl.hidden = false;
    statusEl.textContent = message;
    statusEl.dataset.state = isError ? "error" : "ok";
    statusEl.focus();
  };

  // Auto-suggest key and slug from title on the create form until manually edited.
  const createForm = workspace.querySelector<HTMLFormElement>(
    'form[data-line-form="create"]',
  );
  if (createForm) {
    const titleInput = createForm.querySelector<HTMLInputElement>(
      "[data-line-title-source]",
    );
    const keyInput = createForm.querySelector<HTMLInputElement>(
      "[data-line-key-target]",
    );
    const slugInput = createForm.querySelector<HTMLInputElement>(
      "[data-line-slug-target]",
    );
    let keyTouched = false;
    let slugTouched = false;
    keyInput?.addEventListener("input", () => {
      keyTouched = keyInput.value.trim().length > 0;
    });
    slugInput?.addEventListener("input", () => {
      slugTouched = slugInput.value.trim().length > 0;
    });
    titleInput?.addEventListener("input", () => {
      const suggested = slugifyLineKey(titleInput.value);
      if (keyInput && !keyTouched) keyInput.value = suggested;
      if (slugInput && !slugTouched) slugInput.value = suggested;
    });
  }

  // Add / remove base-recipe template ingredient rows.
  workspace.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    const addButton = target?.closest<HTMLButtonElement>(
      "[data-add-template-row]",
    );
    if (addButton && rowBlueprint) {
      const host = addButton
        .closest("fieldset")
        ?.querySelector<HTMLElement>("[data-line-template-rows]");
      if (host) {
        host.appendChild(rowBlueprint.content.cloneNode(true));
      }
      return;
    }
    const removeButton = target?.closest<HTMLButtonElement>(
      "[data-remove-template-row]",
    );
    if (removeButton) {
      removeButton.closest("[data-line-template-row]")?.remove();
    }
  });

  // Handle create and edit forms.
  workspace
    .querySelectorAll<HTMLFormElement>("form[data-line-form]")
    .forEach((form) => {
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const mode = form.dataset.lineForm;
        const endpoint = form.dataset.endpoint || "/api/admin/lines";
        const submitter = form.querySelector<HTMLButtonElement>(
          'button[type="submit"]',
        );
        try {
          const line = buildLinePayload(form);
          const payload: Record<string, unknown> = {
            operationId: crypto.randomUUID(),
            line,
          };
          if (mode === "edit") {
            const expectedRevision = Number(
              new FormData(form).get("expectedRevision"),
            );
            payload["expectedRevision"] = expectedRevision;
          }
          if (submitter) submitter.disabled = true;
          const res = await apiRequest(
            endpoint,
            mode === "edit" ? "PUT" : "POST",
            payload,
          );
          if (!res.ok) {
            setStatus(
              res.data.error?.message || "Could not save soap line.",
              true,
            );
            return;
          }
          setStatus(
            mode === "edit"
              ? `Saved "${line.title}". Reloading…`
              : `Created "${line.title}". Reloading…`,
          );
          window.location.reload();
        } catch (error) {
          setStatus(
            error instanceof Error
              ? error.message
              : "Could not save soap line.",
            true,
          );
        } finally {
          if (submitter) submitter.disabled = false;
        }
      });
    });

  // Handle delete buttons.
  workspace
    .querySelectorAll<HTMLButtonElement>("[data-line-delete]")
    .forEach((button) => {
      button.addEventListener("click", async () => {
        const lineKey = button.dataset.lineKey || "";
        const lineTitle = button.dataset.lineTitle || lineKey;
        const expectedRevision = Number(button.dataset.lineRevision || 0);
        if (
          !lineKey ||
          !window.confirm(
            `Delete soap line "${lineTitle}" permanently? Lines still referenced by products cannot be deleted.`,
          )
        )
          return;
        button.disabled = true;
        try {
          const res = await apiRequest(
            `/api/admin/lines/${encodeURIComponent(lineKey)}`,
            "DELETE",
            {
              operationId: crypto.randomUUID(),
              expectedRevision,
            },
          );
          if (!res.ok) {
            setStatus(
              res.data.error?.message || "Could not delete soap line.",
              true,
            );
            button.disabled = false;
            return;
          }
          setStatus(`Deleted "${lineTitle}". Reloading…`);
          window.location.reload();
        } catch (error) {
          setStatus(
            error instanceof Error
              ? error.message
              : "Could not delete soap line.",
            true,
          );
          button.disabled = false;
        }
      });
    });
}

function initLineRecipePrefill() {
  document
    .querySelectorAll<HTMLButtonElement>("[data-prefill-line-recipe]")
    .forEach((button) => {
      if (button.dataset.prefillReady === "true") return;
      button.dataset.prefillReady = "true";
      button.addEventListener("click", () => {
        const host = button.closest<HTMLElement>("[data-line-template]");
        const status = host?.querySelector<HTMLElement>(
          "[data-prefill-line-status]",
        );
        const recipeForm = document.querySelector<HTMLFormElement>(
          'form[data-maker-form="recipe"]',
        );
        if (!host) return;
        if (!recipeForm) {
          if (status) {
            status.textContent =
              "Open the private Formula & Recipe section below on a saved soap product to apply this draft prefill.";
            status.focus();
          }
          return;
        }
        try {
          const template = JSON.parse(
            host.dataset.lineTemplate || "{}",
          ) as BaseRecipeTemplate;
          const lineTitle = host.dataset.lineTemplateTitle || "this soap line";
          const { appliedCount, missingKeys } = applyBaseRecipeTemplateToForm(
            recipeForm,
            template,
          );
          const missingNote = missingKeys.length
            ? ` Unmatched supply keys skipped: ${missingKeys.join(", ")}.`
            : "";
          if (status) {
            status.textContent = `Prefilled draft from ${lineTitle} (${appliedCount} base ${appliedCount === 1 ? "ingredient" : "ingredients"} applied).${missingNote} Review below and click Save private recipe when ready.`;
            status.focus();
          }
          document
            .getElementById("maker-recipe-title")
            ?.scrollIntoView({ behavior: "smooth", block: "start" });
        } catch {
          if (status) {
            status.textContent =
              "The base formula template could not be parsed.";
            status.focus();
          }
        }
      });
    });
}

if (typeof document !== "undefined") {
  initLinesWorkspace();
  initLineRecipePrefill();
}
