import type { AdminPromotion } from "../server/commerce/promotions.ts";

function csrfToken(): string {
  return (
    document
      .querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
      ?.content?.trim() ?? ""
  );
}

function formatUsd(minor: number): string {
  return `$${(minor / 100).toFixed(2)}`;
}

function summarizePromotion(promo: AdminPromotion): string {
  if (promo.kind === "percent_off" && promo.percentBps !== null) {
    const pct = promo.percentBps / 100;
    const label = Number.isInteger(pct)
      ? `${pct}% off`
      : `${pct.toFixed(2)}% off`;
    return promo.maxDiscountMinor
      ? `${label} (max ${formatUsd(promo.maxDiscountMinor)})`
      : label;
  }
  if (promo.kind === "fixed_off" && promo.amountMinor !== null) {
    return `${formatUsd(promo.amountMinor)} off`;
  }
  if (
    promo.kind === "bundle_fixed_price" &&
    promo.bundleQty !== null &&
    promo.bundlePriceMinor !== null
  ) {
    return `${promo.bundleQty} for ${formatUsd(promo.bundlePriceMinor)}`;
  }
  return promo.kind;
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

function badge(text: string, dataAttr?: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "inventory-state";
  span.textContent = text;
  if (dataAttr) span.setAttribute(dataAttr, "");
  return span;
}

function renderPromotionsList(
  container: HTMLElement,
  activeBadge: HTMLElement | null,
  promotions: AdminPromotion[],
): void {
  const activeCount = promotions.filter((promo) => promo.active).length;
  if (activeBadge) activeBadge.textContent = `${activeCount} active`;
  container.replaceChildren();
  if (!promotions.length) {
    const empty = document.createElement("p");
    empty.className = "inventory-promotions-empty";
    empty.setAttribute("data-promotions-empty", "");
    empty.textContent =
      "No promotions saved yet. Use a preset or create a promotion below.";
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
      badge(summarizePromotion(promo)),
    );
    if (promo.eligibleCategory) badges.append(badge(promo.eligibleCategory));
    if (promo.firstOrderOnly) badges.append(badge("First order only"));
    badges.append(
      badge(promo.active ? "Active" : "Paused", "data-promo-state-badge"),
    );

    const details = document.createElement("p");
    details.className = "inventory-promotion-details";
    const capText =
      promo.maxRedemptions !== null
        ? ` / ${promo.maxRedemptions}`
        : " (no cap)";
    details.append("Key: ");
    const codeEl = document.createElement("code");
    codeEl.textContent = promo.promoKey;
    details.append(
      codeEl,
      ` · Redemptions: ${promo.redemptionCount}${capText} · Revision ${promo.revision}`,
    );

    meta.append(title, badges, details);

    const actions = document.createElement("div");
    actions.className = "inventory-promotion-actions";
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-promo-toggle", "");
    button.dataset.promoKey = promo.promoKey;
    button.dataset.promoRevision = String(promo.revision);
    button.dataset.promoNextActive = String(!promo.active);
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
  const submitBtn = form?.querySelector<HTMLButtonElement>(
    "[data-promotions-submit]",
  );

  const announce = (message: string) => {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.focus();
  };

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
    }
  };

  const refreshList = async () => {
    if (!listEl) return;
    const res = await adminRequest<{ promotions?: AdminPromotion[] }>(
      "/api/admin/promotions",
      "GET",
    );
    if (res.ok && Array.isArray(res.data.promotions)) {
      renderPromotionsList(listEl, activeBadge, res.data.promotions);
    }
  };

  const setInput = (name: string, value: string | boolean) => {
    if (!form) return;
    const el = form.elements.namedItem(name);
    if (el instanceof HTMLInputElement) {
      if (el.type === "checkbox") el.checked = Boolean(value);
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
        setInput("active", true);
        announce("Loaded FIRST25 preset. Review and submit to save.");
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
        setInput("active", true);
        announce(
          "Loaded 3-for-$25 Soap Bundle preset. Review and submit to save.",
        );
      }
    });
  }

  kindSelect?.addEventListener("change", syncKindFields);
  syncKindFields();

  form?.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity() || !submitBtn) return;
    submitBtn.disabled = true;
    try {
      const data = new FormData(form);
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
        announce(res.data.error?.message ?? "Promotion could not be created.");
        return;
      }
      form.reset();
      syncKindFields();
      await refreshList();
      announce(
        `Saved promotion "${res.data.promotion.title}" (${res.data.promotion.promoKey}).`,
      );
    } catch (error) {
      announce(
        error instanceof Error
          ? error.message
          : "Promotion could not be created.",
      );
    } finally {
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
    try {
      const res = await adminRequest<{ promotion?: AdminPromotion }>(
        `/api/admin/promotions/${encodeURIComponent(promoKey)}`,
        "PUT",
        {
          operationId: crypto.randomUUID(),
          expectedRevision,
          active: nextActive,
        },
      );
      if (!res.ok || !res.data.promotion) {
        announce(
          res.data.error?.message ?? "Promotion status could not be updated.",
        );
        return;
      }
      await refreshList();
      announce(
        `Promotion "${res.data.promotion.title}" is now ${res.data.promotion.active ? "active" : "paused"} (revision ${res.data.promotion.revision}).`,
      );
    } catch {
      announce("Promotion status could not be updated.");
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
