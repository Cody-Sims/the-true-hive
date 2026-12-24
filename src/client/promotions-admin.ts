import type { AdminPromotion } from "../server/commerce/promotions.ts";
import {
  promotionSummary,
  promotionToggleConfirm,
} from "../domain/promotion-copy.ts";
import { slugifyKey } from "../domain/record-key.ts";
import {
  STATUS_ICON_PATHS,
  type StatusIcon,
} from "../components/admin/presentation.ts";
import { setMoneyFieldValue, syncMoneyField } from "./money-field.ts";

function csrfToken(): string {
  return (
    document
      .querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
      ?.content?.trim() ?? ""
  );
}

function optionalInt(raw: FormDataEntryValue | null): number | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const parsed = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(parsed)) {
    throw new Error("Numeric promotion fields must be whole numbers.");
  }
  return parsed;
}

async function adminRequest<T>(
  url: string,
  method: "GET" | "POST" | "PUT",
  body?: unknown,
): Promise<{
  ok: boolean;
  status: number;
  data: T & { error?: { code?: string; message?: string } };
}> {
  const response = await fetch(url, {
    method,
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(method !== "GET" ? { "X-CSRF-Token": csrfToken() } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = (await response.json().catch(() => ({}))) as T & {
    error?: { code?: string; message?: string };
  };
  return { ok: response.ok, status: response.status, data };
}

// Mirrors StatusBadge.astro so server- and client-rendered rows look the same.
function badge(
  text: string,
  options: { tone?: string; icon?: StatusIcon; state?: boolean } = {},
): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "inventory-badge";
  span.dataset.tone = options.tone ?? "neutral";
  if (!options.icon) {
    span.dataset.compact = "true";
    span.dataset.variant = "count";
  } else {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "inventory-badge-icon");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", STATUS_ICON_PATHS[options.icon]);
    svg.append(path);
    span.append(svg);
  }
  const label = document.createElement("span");
  label.className = "inventory-badge-text";
  label.textContent = text;
  span.append(label);
  if (options.state) span.setAttribute("data-promo-state-badge", "");
  return span;
}

function stateBadge(active: boolean): HTMLSpanElement {
  return badge(active ? "Active" : "Paused", {
    tone: active ? "ok" : "neutral",
    icon: active ? "check" : "clock",
    state: true,
  });
}

function renderPromotionsList(
  container: HTMLElement,
  activeBadge: HTMLElement | null,
  promotions: AdminPromotion[],
): void {
  const activeCount = promotions.filter((promo) => promo.active).length;
  const countText = activeBadge?.querySelector(".inventory-badge-text");
  if (activeBadge)
    (countText ?? activeBadge).textContent = `${activeCount} active`;
  container.replaceChildren();
  if (!promotions.length) {
    const empty = document.createElement("p");
    empty.className = "inventory-promotions-empty";
    empty.setAttribute("data-promotions-empty", "");
    empty.textContent =
      "No promotions saved yet. Choose New promotion to start from a preset.";
    container.append(empty);
    return;
  }
  const ul = document.createElement("ul");
  ul.className = "inventory-promotions-items";
  for (const promo of promotions) {
    const li = document.createElement("li");
    li.className = "inventory-promotion-row";
    li.dataset.promotionItem = promo.promoKey;

    const meta = document.createElement("div");
    meta.className = "inventory-promotion-meta";
    const title = document.createElement("strong");
    title.textContent = promo.title;

    const badges = document.createElement("span");
    badges.className = "inventory-promotion-badges";
    badges.append(
      badge(promo.code ? `Code: ${promo.code}` : "Auto-applied"),
      badge(promotionSummary(promo)),
    );
    if (promo.eligibleCategory) badges.append(badge(promo.eligibleCategory));
    if (promo.firstOrderOnly) badges.append(badge("First order only"));
    badges.append(stateBadge(promo.active));

    const details = document.createElement("p");
    details.className = "inventory-promotion-details";
    details.textContent = `Redemptions: ${promo.redemptionCount}${
      promo.maxRedemptions !== null ? ` / ${promo.maxRedemptions}` : " (no cap)"
    }`;
    const tech = document.createElement("details");
    tech.className = "inventory-disclosure inventory-promotion-tech";
    const techSummary = document.createElement("summary");
    techSummary.textContent = "Technical details";
    const techBody = document.createElement("p");
    const codeEl = document.createElement("code");
    codeEl.textContent = promo.promoKey;
    techBody.append("Key: ", codeEl, ` · Revision ${promo.revision}`);
    tech.append(techSummary, techBody);

    meta.append(title, badges, details, tech);

    const actions = document.createElement("div");
    actions.className = "inventory-promotion-actions";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "inventory-btn";
    button.dataset.variant = "secondary";
    button.dataset.size = "default";
    button.setAttribute("data-promo-toggle", "");
    button.dataset.promoKey = promo.promoKey;
    button.dataset.promoRevision = String(promo.revision);
    button.dataset.promoNextActive = String(!promo.active);
    button.dataset.promoTitle = promo.title;
    const confirm = promotionToggleConfirm(promo.title, promo.active);
    button.dataset.confirm = confirm.message;
    button.dataset.confirmTitle = confirm.title;
    button.dataset.confirmLabel = confirm.label;
    button.setAttribute(
      "aria-label",
      `${promo.active ? "Pause" : "Activate"} ${promo.title}`,
    );
    button.textContent = promo.active ? "Pause" : "Activate";
    actions.append(button);

    li.append(meta, actions);
    ul.append(li);
  }
  container.append(ul);
}

function initPromotionsPanel(panel: HTMLElement): void {
  const statusEl = panel.querySelector<HTMLElement>("[data-promotions-status]");
  const activeBadge = panel.querySelector<HTMLElement>(
    "[data-promotions-active-count]",
  );
  const listEl = panel.querySelector<HTMLElement>("[data-promotions-list]");
  const form = panel.querySelector<HTMLFormElement>(
    "[data-promotions-create-form]",
  );
  const kindSelect = form?.querySelector<HTMLSelectElement>(
    "[data-promo-kind-select]",
  );
  const submitBtn = panel.querySelector<HTMLButtonElement>(
    "[data-promotions-submit]",
  );

  const createDialog = panel.querySelector<HTMLDialogElement>(
    "[data-promotions-create]",
  );
  const opener = panel.querySelector<HTMLButtonElement>(
    "[data-open-promotion]",
  );
  const closeBtn = createDialog?.querySelector<HTMLButtonElement>(
    "[data-dismiss-promotion]",
  );
  const editor = createDialog?.querySelector<HTMLElement>(
    "[data-promo-editor]",
  );
  const createStatus = createDialog?.querySelector<HTMLElement>(
    "[data-promo-create-status]",
  );
  const keyDetails = form?.querySelector<HTMLDetailsElement>(
    "[data-promo-key-details]",
  );
  const keyInput = form?.elements.namedItem("promoKey");
  const titleInput = form?.elements.namedItem("title");
  let keyEdited = false;
  let creating = false;

  const createFeedback = (
    message: string,
    tone: "info" | "bad" = "info",
    focus = false,
  ) => {
    if (!createStatus) return;
    createStatus.dataset.tone = tone;
    createStatus.textContent = message;
    if (focus) createStatus.focus();
  };

  const announce = (
    message: string,
    undo?: () => Promise<void>,
    tone: "ok" | "bad" = "ok",
  ) => {
    if (!statusEl) return;
    statusEl.dataset.tone = tone;
    statusEl.textContent = message;
    if (undo) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "inventory-btn";
      button.dataset.variant = "secondary";
      button.dataset.size = "compact";
      button.textContent = "Undo";
      button.setAttribute("data-promo-undo", "");
      button.addEventListener("click", () => {
        button.disabled = true;
        void undo();
      });
      statusEl.append(button);
    }
    statusEl.focus();
  };

  const deriveKey = () => {
    if (
      keyEdited ||
      !(keyInput instanceof HTMLInputElement) ||
      !(titleInput instanceof HTMLInputElement)
    )
      return;
    keyInput.value = slugifyKey(titleInput.value);
  };
  if (keyInput instanceof HTMLInputElement) {
    // JS derives the key from the title; the field stays reachable under a closed disclosure.
    keyDetails?.removeAttribute("open");
    keyInput.addEventListener("input", () => {
      keyEdited = keyInput.value !== "";
    });
    keyInput.addEventListener("invalid", () => {
      if (keyDetails) keyDetails.open = true;
    });
  }
  if (titleInput instanceof HTMLInputElement)
    titleInput.addEventListener("input", deriveKey);

  const syncKindFields = () => {
    if (!form || !kindSelect) return;
    const selected = kindSelect.value;
    for (const label of form.querySelectorAll<HTMLElement>(
      "[data-promo-kind-field]",
    )) {
      const visible = label.dataset.promoKindField === selected;
      label.hidden = !visible;
      for (const input of label.querySelectorAll<HTMLInputElement>("input")) {
        input.disabled = !visible;
        input.required = visible;
      }
      if (label.hasAttribute("data-money-field")) syncMoneyField(label);
    }
  };

  const resetDraft = () => {
    form?.reset();
    keyEdited = false;
    keyDetails?.removeAttribute("open");
    syncKindFields();
    createFeedback("");
  };
  const dismiss = () => {
    if (creating || !createDialog?.open) return;
    resetDraft();
    createDialog.close();
    opener?.focus();
  };
  opener?.addEventListener("click", () => {
    if (creating || !createDialog || createDialog.open) return;
    createDialog.showModal();
    const body = createDialog.querySelector<HTMLElement>(
      ".location-dialog-body",
    );
    if (body) body.scrollTop = 0;
    if (titleInput instanceof HTMLInputElement)
      titleInput.focus({ preventScroll: true });
  });
  closeBtn?.addEventListener("click", dismiss);
  createDialog?.addEventListener("cancel", (event) => {
    event.preventDefault();
    dismiss();
  });

  const refreshList = async () => {
    if (!listEl) return false;
    const res = await adminRequest<{ promotions?: AdminPromotion[] }>(
      "/api/admin/promotions",
      "GET",
    );
    if (res.ok && Array.isArray(res.data.promotions)) {
      renderPromotionsList(listEl, activeBadge, res.data.promotions);
      return true;
    }
    return false;
  };

  const setInput = (name: string, value: string | boolean) => {
    if (!form) return;
    const el = form.elements.namedItem(name);
    if (el instanceof HTMLInputElement) {
      const money = el.closest<HTMLElement>("[data-money-field]");
      if (money)
        setMoneyFieldValue(
          money,
          value === "" || typeof value === "boolean" ? null : Number(value),
        );
      else if (el.type === "checkbox") el.checked = Boolean(value);
      else el.value = String(value);
    } else if (el instanceof HTMLSelectElement) {
      el.value = String(value);
    }
  };

  for (const presetBtn of panel.querySelectorAll<HTMLButtonElement>(
    "[data-promo-preset]",
  )) {
    presetBtn.addEventListener("click", () => {
      const preset = presetBtn.dataset.promoPreset;
      if (preset === "first25") {
        setInput("promoKey", "first-25");
        setInput("title", "First Bar 25% Off");
        setInput("code", "FIRST25");
        setInput("kind", "percent_off");
        syncKindFields();
        setInput("percentBps", "2500");
        setInput("eligibleCategory", "soap");
        setInput("maxDiscountMinor", "");
        setInput("maxRedemptions", "");
        setInput("firstOrderOnly", true);
        setInput("active", false);
        keyEdited = true;
        createFeedback(
          "Loaded FIRST25 preset. Review it; it saves paused unless you turn on Make it live now.",
        );
      } else if (preset === "bundle3for25") {
        setInput("promoKey", "bundle-3-for-25");
        setInput("title", "3-for-$25 Soap Bundle");
        setInput("code", "");
        setInput("kind", "bundle_fixed_price");
        syncKindFields();
        setInput("bundleQty", "3");
        setInput("bundlePriceMinor", "2500");
        setInput("eligibleCategory", "soap");
        setInput("maxDiscountMinor", "");
        setInput("maxRedemptions", "");
        setInput("firstOrderOnly", false);
        setInput("active", false);
        keyEdited = true;
        createFeedback(
          "Loaded 3-for-$25 Soap Bundle preset. Review it; it saves paused unless you turn on Make it live now.",
        );
      }
    });
  }

  kindSelect?.addEventListener("change", syncKindFields);
  syncKindFields();

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (creating || !createDialog?.open || !form.reportValidity() || !submitBtn)
      return;
    creating = true;
    submitBtn.disabled = true;
    if (closeBtn) closeBtn.disabled = true;
    createFeedback("Saving promotion…");
    try {
      const data = new FormData(form);
      if (editor) editor.inert = true;
      const kind = String(data.get("kind") ?? "percent_off");
      const rawCode = String(data.get("code") ?? "").trim();
      const rawCategory = String(data.get("eligibleCategory") ?? "").trim();
      const payload: Record<string, unknown> = {
        operationId: crypto.randomUUID(),
        promoKey: String(data.get("promoKey") ?? "").trim(),
        title: String(data.get("title") ?? "").trim(),
        code: rawCode ? rawCode.toUpperCase() : null,
        kind,
        eligibleCategory: rawCategory || null,
        maxDiscountMinor: optionalInt(data.get("maxDiscountMinor")),
        maxRedemptions: optionalInt(data.get("maxRedemptions")),
        firstOrderOnly: data.has("firstOrderOnly"),
        active: data.has("active"),
      };
      if (kind === "percent_off") {
        payload["percentBps"] = optionalInt(data.get("percentBps"));
      } else if (kind === "fixed_off") {
        payload["amountMinor"] = optionalInt(data.get("amountMinor"));
      } else if (kind === "bundle_fixed_price") {
        payload["bundleQty"] = optionalInt(data.get("bundleQty"));
        payload["bundlePriceMinor"] = optionalInt(data.get("bundlePriceMinor"));
      }
      const res = await adminRequest<{ promotion?: AdminPromotion }>(
        "/api/admin/promotions",
        "POST",
        payload,
      );
      if (!res.ok || !res.data.promotion) {
        createFeedback(
          res.data.error?.message ?? "Promotion could not be created.",
          "bad",
          true,
        );
        return;
      }
      resetDraft();
      createDialog.close();
      const refreshed = await refreshList().catch(() => false);
      const saved = res.data.promotion;
      announce(
        `Saved promotion "${saved.title}" as ${saved.active ? "live" : "paused"}.` +
          (!refreshed
            ? " Reload the page to refresh the list."
            : !saved.active
              ? " Use Activate in the list when you're ready."
              : ""),
      );
    } catch (error) {
      createFeedback(
        error instanceof Error
          ? error.message
          : "Promotion could not be created.",
        "bad",
        true,
      );
    } finally {
      creating = false;
      if (editor) editor.inert = false;
      if (closeBtn) closeBtn.disabled = false;
      submitBtn.disabled = false;
    }
  });

  panel.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement)) return;
    if (!target.hasAttribute("data-promo-toggle")) return;
    const promoKey = target.dataset.promoKey ?? "";
    const expectedRevision = Number(target.dataset.promoRevision ?? "");
    const nextActive = target.dataset.promoNextActive === "true";
    if (
      !promoKey ||
      !Number.isInteger(expectedRevision) ||
      expectedRevision < 1
    )
      return;
    target.disabled = true;
    const setActive = async (
      key: string,
      revision: number,
      active: boolean,
    ): Promise<AdminPromotion | null> => {
      const res = await adminRequest<{ promotion?: AdminPromotion }>(
        `/api/admin/promotions/${encodeURIComponent(key)}`,
        "PUT",
        {
          operationId: crypto.randomUUID(),
          expectedRevision: revision,
          active,
        },
      );
      if (!res.ok || !res.data.promotion) {
        announce(
          res.data.error?.message ?? "Promotion status could not be updated.",
          undefined,
          "bad",
        );
        return null;
      }
      return res.data.promotion;
    };
    try {
      const updated = await setActive(promoKey, expectedRevision, nextActive);
      if (!updated) return;
      await refreshList();
      announce(
        `Promotion "${updated.title}" is now ${updated.active ? "live" : "paused"}.`,
        async () => {
          try {
            const undone = await setActive(
              updated.promoKey,
              updated.revision,
              !updated.active,
            );
            if (!undone) return;
            await refreshList();
            announce(
              `Undone. "${undone.title}" is ${undone.active ? "live" : "paused"} again.`,
            );
          } catch {
            announce(
              "Promotion status could not be updated.",
              undefined,
              "bad",
            );
          }
        },
      );
    } catch {
      announce("Promotion status could not be updated.", undefined, "bad");
    } finally {
      target.disabled = false;
    }
  });
}

for (const panel of document.querySelectorAll<HTMLElement>(
  "[data-promotions-panel]",
)) {
  initPromotionsPanel(panel);
}
