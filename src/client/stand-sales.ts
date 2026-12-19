import { formatUsd } from "../domain/money-input.ts";
import { badgeHtml } from "./maker-ui.ts";
import {
  partitionSaleVariants,
  saleTotal,
  sellableAt,
  type SaleStock,
} from "../domain/stand-sales.ts";
import type { MakerWorkspace } from "../server/inventory/maker.ts";

type ShowStatus = (message: string, isError?: boolean) => void;
type Phase = "idle" | "changed" | "blocked" | "ready";

interface ApiResult<T> {
  ok: boolean;
  data: T & { error?: { message?: string } };
}

async function api<T = Record<string, unknown>>(
  url: string,
  body: unknown,
): Promise<ApiResult<T>> {
  const token =
    document
      .querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
      ?.content?.trim() ?? "";
  const response = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      "x-csrf-token": token,
    },
    body: JSON.stringify(body),
  });
  const data = (await response
    .json()
    .catch(() => ({}))) as ApiResult<T>["data"];
  return { ok: response.ok, data };
}

function escapeHtml(value: unknown) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const barsText = (count: number) => `${count} ${count === 1 ? "bar" : "bars"}`;

export function initStandSales(
  section: HTMLElement,
  state: MakerWorkspace,
  showStatus: ShowStatus,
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
  const previewBtn = section.querySelector<HTMLButtonElement>(
    "[data-sale-preview-button]",
  );
  const hintEl = section.querySelector<HTMLElement>("[data-sale-confirm-hint]");
  const totalUnitsEl = section.querySelector<HTMLElement>(
    "[data-sale-total-units]",
  );
  const totalValueEl = section.querySelector<HTMLElement>(
    "[data-sale-total-value]",
  );
  const list = section.querySelector<HTMLElement>("[data-sale-list]");
  const outDetails =
    section.querySelector<HTMLDetailsElement>("[data-sale-out]");
  const outList = section.querySelector<HTMLElement>("[data-sale-out-list]");
  const outCount = section.querySelector<HTMLElement>("[data-sale-out-count]");
  let sourceType: "manual" | "ai_text" | "ai_photo" = "manual";
  let lastPayload: Record<string, unknown> | null = null;
  let busy = false;
  let phase: Phase = "idle";

  let stock: SaleStock | null = null;
  try {
    stock = form?.dataset["saleStock"]
      ? (JSON.parse(form.dataset["saleStock"]) as SaleStock)
      : null;
  } catch {
    stock = null;
  }

  const rows = () => [
    ...(form?.querySelectorAll<HTMLElement>("[data-sale-variant]") ?? []),
  ];
  const inputOf = (row: HTMLElement) =>
    row.querySelector<HTMLInputElement>("input[type='number']");
  /** Why the typed quantity cannot be sold here, or "" when it can. */
  const problemOf = (row: HTMLElement) => {
    const input = inputOf(row);
    if (!input) return "";
    const typed = input.value.trim();
    const count = Number(typed);
    if (typed === "" || !Number.isInteger(count) || count < 0)
      return "Enter a whole number of bars.";
    const max = Number(input.max || 0);
    if (count > max)
      return max === 0 ? "None here at this location." : `Only ${max} here.`;
    return "";
  };
  const quantityOf = (row: HTMLElement) =>
    problemOf(row) ? 0 : Number(inputOf(row)?.value || 0);
  /** Shows each row's problem next to its input; true when any row has one. */
  const showProblems = () => {
    let found = false;
    for (const row of rows()) {
      const message = problemOf(row);
      found ||= message !== "";
      if (message) row.closest("details")?.setAttribute("open", "");
      const input = inputOf(row);
      if (message) input?.setAttribute("aria-invalid", "true");
      else input?.removeAttribute("aria-invalid");
      const error = row.querySelector<HTMLElement>("[data-sale-row-error]");
      if (error) {
        error.hidden = message === "";
        error.textContent = message;
      }
    }
    return found;
  };
  const locationKey = () =>
    form?.querySelector<HTMLSelectElement>('select[name="locationKey"]')
      ?.value ?? "";

  const customerEmailInput =
    form?.querySelector<HTMLInputElement>('input[name="customerEmail"]') ??
    null;

  const setHint = (text: string) => {
    if (hintEl) hintEl.textContent = text;
  };

  const totals = () => {
    const quantities: Record<string, number> = {};
    for (const row of rows())
      quantities[row.dataset["saleVariant"] ?? ""] = quantityOf(row);
    return saleTotal(quantities, stock);
  };

  const render = () => {
    const problem = showProblems();
    const total = totals();
    if (totalUnitsEl) totalUnitsEl.textContent = barsText(total.units);
    if (totalValueEl) {
      const show =
        stock !== null && total.units > 0 && total.valueMinor !== null;
      totalValueEl.hidden = !show;
      totalValueEl.textContent = show
        ? `· about ${formatUsd(total.valueMinor)}`
        : "";
    }
    if (confirmBtn) {
      confirmBtn.disabled = busy || problem || phase !== "ready";
      confirmBtn.dataset["variant"] =
        phase === "ready" ? "primary" : "secondary";
    }
    if (previewBtn) {
      previewBtn.disabled = busy || problem;
      previewBtn.dataset["variant"] =
        phase === "ready" ? "secondary" : "primary";
    }
    if (busy) form?.setAttribute("aria-busy", "true");
    else form?.removeAttribute("aria-busy");
    if (busy) return;
    if (problem) setHint("Fix the quantities marked above before previewing.");
    else if (phase === "idle")
      setHint(
        total.units > 0
          ? "Preview the stock impact first. Confirm unlocks when sellable stock covers the sale."
          : "Add bars, then preview the stock impact before confirming.",
      );
    else if (phase === "changed")
      setHint("The sale changed. Preview the stock impact again to confirm.");
    else if (phase === "blocked")
      setHint(
        "Not enough sellable stock. Lower the quantities and preview again.",
      );
    else
      setHint(
        `Ready. Confirming deducts ${barsText(total.units)} from the selected location.`,
      );
  };

  const setPhase = (next: Phase) => {
    phase = next;
    if (next !== "ready" && next !== "blocked") lastPayload = null;
    render();
  };

  const invalidate = () => {
    if (phase === "ready" || phase === "blocked") {
      if (previewEl) previewEl.replaceChildren();
      if (noticeEl) {
        noticeEl.dataset["tone"] = "info";
        noticeEl.textContent =
          "Reserved, paid and curing stock stay protected.";
      }
      setPhase("changed");
    } else render();
  };

  const stockLabel = (sellable: number) =>
    sellable > 0 ? `${sellable} here` : "None here";

  const applyLocation = () => {
    if (!stock || !list) return;
    const location = locationKey();
    const all = rows();
    const byKey = new Map(
      all.map((row) => [row.dataset["saleVariant"] ?? "", row]),
    );
    const variants = state.variants.filter((v) => byKey.has(v.key));
    for (const [key, row] of byKey) {
      const sellable = sellableAt(stock, key, location) ?? 0;
      const input = row.querySelector<HTMLInputElement>("input[type='number']");
      row.dataset["sellable"] = String(sellable);
      if (input) {
        input.max = String(sellable);
        if (Number(input.value || 0) > sellable) input.value = String(sellable);
      }
      const label = row.querySelector<HTMLElement>("[data-sale-stock-label]");
      if (label) label.textContent = stockLabel(sellable);
    }
    const { inStock, outOfStock } = partitionSaleVariants(
      variants,
      stock,
      location,
    );
    for (const { key } of inStock) list.append(byKey.get(key)!);
    for (const { key } of outOfStock) outList?.append(byKey.get(key)!);
    if (outDetails) outDetails.hidden = outOfStock.length === 0;
    if (outCount) outCount.textContent = String(outOfStock.length);
    syncSteppers();
  };

  const syncSteppers = () => {
    for (const row of rows()) {
      const input = row.querySelector<HTMLInputElement>("input[type='number']");
      const plus = row.querySelector<HTMLButtonElement>("[data-step='1']");
      if (input && plus && stock)
        plus.disabled = Number(input.value || 0) >= Number(input.max || 0);
    }
  };

  section
    .querySelectorAll<HTMLButtonElement>("[data-sale-mode]")
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const mode = btn.dataset["saleMode"] || "manual";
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
      for (const card of rows()) {
        card.hidden = Boolean(
          q && !card.textContent?.toLowerCase().includes(q),
        );
      }
    });

  section.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const card = btn.closest<HTMLElement>("[data-sale-variant]");
      const input = card?.querySelector<HTMLInputElement>(
        "input[type='number']",
      );
      if (!input) return;
      const ceiling = stock ? Number(input.max || 0) : 10000;
      input.value = String(
        Math.max(
          0,
          Math.min(
            ceiling,
            Number(input.value || 0) + Number(btn.dataset["step"] || 0),
          ),
        ),
      );
      syncSteppers();
      invalidate();
    });
  });

  form?.addEventListener("input", (event) => {
    const target = event.target as HTMLElement;
    if (target.closest("[data-sale-search]")) return;
    syncSteppers();
    invalidate();
  });
  form?.addEventListener("change", (event) => {
    const target = event.target as HTMLElement;
    if (target.matches('select[name="locationKey"]')) applyLocation();
    if (!target.closest("[data-sale-search]")) invalidate();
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
    if (busy || showProblems()) return;
    const payload = buildPayload();
    if (!payload || !payload.lines.length) {
      return showStatus("Add at least one sold bar before previewing.", true);
    }
    busy = true;
    render();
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
    }>("/api/admin/sales/stand/preview", {
      locationKey: payload.locationKey,
      lines: payload.lines,
    });
    busy = false;
    if (!res.ok) {
      setPhase("idle");
      return showStatus(
        res.data.error?.message || "Could not preview stand sale.",
        true,
      );
    }
    if (previewEl) {
      previewEl.innerHTML = res.data.lines
        .map(
          (l) =>
            `<div class="stand-sale-item"><div class="stand-sale-item-top"><strong>${escapeHtml(l.title)} · ${escapeHtml(l.label)}</strong>${badgeHtml(l.shortage > 0 ? "bad" : "ok", l.shortage > 0 ? `Short ${l.shortage}` : `−${l.quantity} bars`)}</div><div class="stand-sale-item-meta"><span>Sellable: ${l.beforeSellable} → ${l.afterSellable}</span>${l.held + l.committed + l.unavailable > 0 ? `<span>Protected: ${l.held} held · ${l.committed} paid · ${l.unavailable} curing</span>` : ""}</div></div>`,
        )
        .join("");
    }
    if (noticeEl) {
      noticeEl.dataset["tone"] = res.data.canCommit ? "ok" : "bad";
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
    setPhase(res.data.canCommit ? "ready" : "blocked");
  });

  confirmBtn?.addEventListener("click", async () => {
    if (!lastPayload || busy) return;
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
    busy = true;
    render();
    const res = await api<{
      loyalty?: { status?: string; pointsAwarded?: number };
    }>("/api/admin/sales/stand", body);
    if (!res.ok) {
      busy = false;
      render();
      return showStatus(
        res.data.error?.message || "Could not record stand sale.",
        true,
      );
    }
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
      }>(endpoint, body);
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
              `<div class="stand-sale-item"><div class="stand-sale-item-top"><strong>${escapeHtml(l.raw)}</strong>${badgeHtml("neutral", `${l.quantity} bars`, true)}</div><p class="stand-sale-lines">${l.ambiguous || !l.variantKey ? "Ambiguous — select exact bar/mold below before previewing." : `Matched ${escapeHtml(l.variantKey)}`}</p></div>`,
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
      syncSteppers();
      invalidate();
      showStatus(
        "AI draft extracted. Review quantities and preview stock impact before confirming.",
      );
    });

  applyLocation();
  render();
}
