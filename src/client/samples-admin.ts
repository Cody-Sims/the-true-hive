import {
  STATUS_ICON_PATHS,
  TONE_ICONS,
} from "../components/admin/presentation.ts";
import { SOAP_COMPARISON_COLUMNS } from "../components/admin/growth-presentation.ts";
import type {
  RecordSampleDistributionResult,
  SamplesWorkspace,
} from "../server/growth/sampling.ts";

interface EmbeddedWorkspaceState {
  variants: SamplesWorkspace["variants"];
  locations: SamplesWorkspace["locations"];
  batches: SamplesWorkspace["batches"];
}

const WASH_LABELS: Record<string, string> = {
  direct_skin: "Direct on skin",
  washcloth_rag: "Washcloth / rag",
  loofah_sponge: "Loofah / sponge",
  hand_wash: "Hand wash",
  mixed: "Mixed",
};

const CURE_LABELS: Record<string, string> = {
  "0-3w": "0–3 weeks",
  "4-5w": "4–5 weeks",
  "6-7w": "6–7 weeks",
  "8+w": "8+ weeks",
  unknown: "Unlinked / unknown",
};

const workspaceHost = document.querySelector<HTMLElement>(
  "[data-samples-workspace]",
);
if (workspaceHost) initSamplesAdmin(workspaceHost);

function readCsrfToken(): string {
  return (
    document
      .querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
      ?.content?.trim() ?? ""
  );
}

function makeCell(text: string, className?: string): HTMLTableCellElement {
  const td = document.createElement("td");
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

/** Mirrors each column header onto its cells so phone cards can label the values. */
function labelCells(tbody: HTMLTableSectionElement) {
  const labels = [
    ...(tbody.closest("table")?.querySelectorAll<HTMLElement>("thead th") ??
      []),
  ].map((th) => th.textContent?.trim() ?? "");
  for (const row of tbody.rows) {
    [...row.cells].forEach((cell, index) => {
      if (cell.colSpan === 1 && labels[index])
        cell.dataset["label"] = labels[index];
    });
  }
}

/** Same markup as StatusBadge.astro (compact status badge with its tone icon). */
function makeBadge(tone: "ok" | "warn", label: string): HTMLSpanElement {
  const badge = document.createElement("span");
  badge.className = "inventory-badge";
  badge.dataset["tone"] = tone;
  badge.dataset["compact"] = "true";
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "inventory-badge-icon");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", STATUS_ICON_PATHS[TONE_ICONS[tone]]);
  svg.append(path);
  const text = document.createElement("span");
  text.className = "inventory-badge-text";
  text.textContent = label;
  badge.append(svg, text);
  return badge;
}

function formatScore(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)}/10`;
}

function initSamplesAdmin(host: HTMLElement) {
  let state: EmbeddedWorkspaceState;
  try {
    state = JSON.parse(
      host.dataset.samplesWorkspace || "{}",
    ) as EmbeddedWorkspaceState;
  } catch {
    return;
  }

  const form = host.querySelector<HTMLFormElement>("form[data-sample-form]");
  if (!form) return;

  const variantSelect = form.querySelector<HTMLSelectElement>(
    'select[name="variantKey"]',
  );
  const locationSelect = form.querySelector<HTMLSelectElement>(
    'select[name="locationKey"]',
  );
  const batchSelect = form.querySelector<HTMLSelectElement>(
    'select[name="batchId"]',
  );
  const quantityInput = form.querySelector<HTMLInputElement>(
    'input[name="quantity"]',
  );
  const aliasInput = form.querySelector<HTMLInputElement>(
    'input[name="recipientAlias"]',
  );
  const cogsInput = form.querySelector<HTMLInputElement>(
    'input[name="unitCogsMinor"]',
  );
  const submitButton = form.querySelector<HTMLButtonElement>(
    "[data-sample-submit]",
  );
  const stockHint = form.querySelector<HTMLElement>("[data-sample-stock-hint]");
  const statusEl = form.querySelector<HTMLElement>("[data-sample-status]");
  const receiptEl = form.querySelector<HTMLElement>("[data-sample-receipt]");
  const receiptCode = form.querySelector<HTMLElement>(
    "[data-sample-receipt-code]",
  );
  const receiptOnHand = form.querySelector<HTMLElement>(
    "[data-sample-receipt-onhand]",
  );
  const receiptPrint = form.querySelector<HTMLAnchorElement>(
    "[data-sample-receipt-print]",
  );
  const receiptFeedback = form.querySelector<HTMLAnchorElement>(
    "[data-sample-receipt-feedback]",
  );

  let pendingOperationId: string | null = null;
  const resetPendingOperation = () => {
    pendingOperationId = null;
  };

  const syncBatchAndStockHint = () => {
    const selectedVariant = state.variants.find(
      (v) => v.variantKey === variantSelect?.value,
    );
    const selectedLocationKey = locationSelect?.value ?? "";

    if (stockHint) {
      const level = selectedVariant?.levels.find(
        (l) => l.locationKey === selectedLocationKey,
      );
      stockHint.textContent = level
        ? `${selectedVariant?.sku ?? ""} · Sellable: ${level.sellable} of ${level.onHand} on hand (holds: ${level.held}, paid: ${level.committed}, curing: ${level.unavailable}).`
        : "No stock record found for this variant at the selected location.";
    }

    if (batchSelect) {
      const previous = batchSelect.value;
      batchSelect.replaceChildren();
      const blank = document.createElement("option");
      blank.value = "";
      blank.textContent = "No linked batch";
      batchSelect.appendChild(blank);

      const matchingBatches = state.batches.filter(
        (b) => !selectedVariant || b.productKey === selectedVariant.productKey,
      );
      for (const batch of matchingBatches) {
        const option = document.createElement("option");
        option.value = batch.id;
        option.textContent = `${batch.code} (${batch.curingStatus})`;
        batchSelect.appendChild(option);
      }
      if (matchingBatches.some((b) => b.id === previous)) {
        batchSelect.value = previous;
      }
    }
  };

  variantSelect?.addEventListener("change", () => {
    resetPendingOperation();
    syncBatchAndStockHint();
  });
  locationSelect?.addEventListener("change", () => {
    resetPendingOperation();
    syncBatchAndStockHint();
  });
  batchSelect?.addEventListener("change", resetPendingOperation);
  quantityInput?.addEventListener("input", resetPendingOperation);
  aliasInput?.addEventListener("input", resetPendingOperation);
  form.addEventListener("input", resetPendingOperation);

  syncBatchAndStockHint();

  const showStatus = (message: string, isError = false) => {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.dataset["tone"] = isError ? "bad" : "ok";
    statusEl.setAttribute("role", isError ? "alert" : "status");
    statusEl.hidden = false;
    statusEl.focus();
  };

  const renderLongevityRows = (
    tbody: HTMLTableSectionElement | null,
    buckets: SamplesWorkspace["longevity"]["byWashMethod"],
    labelFn: (key: string) => string,
  ) => {
    if (!tbody) return;
    tbody.replaceChildren();
    if (!buckets.length) {
      const tr = document.createElement("tr");
      const td = makeCell("No feedback responses yet.", "admin-muted");
      td.colSpan = 5;
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const bucket of buckets) {
      const tr = document.createElement("tr");
      tr.appendChild(makeCell(labelFn(bucket.groupKey)));
      tr.appendChild(makeCell(String(bucket.count), "num"));
      tr.appendChild(makeCell(String(bucket.medianDaysLasted), "num"));
      tr.appendChild(makeCell(String(bucket.medianWashesLasted), "num"));
      tr.appendChild(makeCell(formatScore(bucket.meanOverallScore), "num"));
      tbody.appendChild(tr);
    }
    labelCells(tbody);
  };

  const applyWorkspaceSnapshot = (fresh: SamplesWorkspace) => {
    state = {
      variants: fresh.variants,
      locations: fresh.locations,
      batches: fresh.batches,
    };
    syncBatchAndStockHint();

    const kpiSamples = host.querySelector<HTMLElement>("[data-kpi-samples]");
    const kpiBars = host.querySelector<HTMLElement>("[data-kpi-bars]");
    const kpiFeedback = host.querySelector<HTMLElement>("[data-kpi-feedback]");
    const kpiRate = host.querySelector<HTMLElement>("[data-kpi-rate]");
    if (kpiSamples)
      kpiSamples.textContent = String(fresh.longevity.totalSamplesDistributed);
    if (kpiBars)
      kpiBars.textContent = String(fresh.longevity.totalBarsDistributed);
    if (kpiFeedback)
      kpiFeedback.textContent = String(fresh.longevity.totalFeedback);
    if (kpiRate)
      kpiRate.textContent =
        fresh.longevity.totalSamplesDistributed === 0
          ? "—"
          : `${fresh.longevity.sampleResponseRate}%`;
    const kpiRateDetail = host.querySelector<HTMLElement>(
      "[data-kpi-rate-detail]",
    );
    if (kpiRateDetail)
      kpiRateDetail.textContent = `${fresh.longevity.respondedSamples} of ${fresh.longevity.totalSamplesDistributed} samples`;
    const insightsCount = host.querySelector<HTMLElement>(
      "[data-insights-count]",
    );
    if (insightsCount)
      insightsCount.textContent = `${fresh.longevity.totalFeedback} ${
        fresh.longevity.totalFeedback === 1 ? "response" : "responses"
      }`;

    const countEl = host.querySelector<HTMLElement>(
      "[data-distributions-count]",
    );
    if (countEl) {
      (countEl.querySelector(".inventory-badge-text") ?? countEl).textContent =
        `${fresh.distributions.length} ${
          fresh.distributions.length === 1 ? "drop" : "drops"
        } shown`;
    }
    const emptyEl = host.querySelector<HTMLElement>(
      "[data-distributions-empty]",
    );
    const wrapEl = host.querySelector<HTMLElement>(
      "[data-distributions-table-wrap]",
    );
    if (emptyEl) emptyEl.hidden = fresh.distributions.length > 0;
    if (wrapEl) wrapEl.hidden = fresh.distributions.length === 0;

    const distBody = host.querySelector<HTMLTableSectionElement>(
      "[data-sample-distributions-body]",
    );
    if (distBody) {
      distBody.replaceChildren();
      for (const item of fresh.distributions) {
        const tr = document.createElement("tr");

        const tdCode = document.createElement("td");
        const codeEl = document.createElement("code");
        codeEl.textContent = item.sampleCode;
        tdCode.appendChild(codeEl);
        if (item.recipientAlias) {
          const aliasDiv = document.createElement("div");
          aliasDiv.className = "admin-muted";
          aliasDiv.textContent = item.recipientAlias;
          tdCode.appendChild(aliasDiv);
        }
        tr.appendChild(tdCode);

        const tdProduct = document.createElement("td");
        const strong = document.createElement("strong");
        strong.textContent = item.productTitle;
        tdProduct.appendChild(strong);
        const varDiv = document.createElement("div");
        varDiv.className = "admin-muted";
        varDiv.textContent = item.variantLabel;
        tdProduct.appendChild(varDiv);
        tr.appendChild(tdProduct);

        const tdBatch = document.createElement("td");
        tdBatch.appendChild(
          document.createTextNode(item.batchCode ?? "Unlinked"),
        );
        const locDiv = document.createElement("div");
        locDiv.className = "admin-muted";
        locDiv.textContent = item.locationName ?? item.locationKey;
        tdBatch.appendChild(locDiv);
        tr.appendChild(tdBatch);

        tr.appendChild(makeCell(String(item.quantity), "num"));

        const tdStatus = document.createElement("td");
        const badge = makeBadge(
          item.feedbackSubmitted ? "ok" : "warn",
          item.feedbackSubmitted ? "Feedback in" : "Awaiting",
        );
        tdStatus.appendChild(badge);
        tr.appendChild(tdStatus);

        const tdLink = document.createElement("td");
        const link = document.createElement("a");
        link.className = "samples-print-link inventory-btn";
        link.dataset["variant"] = "secondary";
        link.dataset["size"] = "compact";
        link.href = item.cardPrintUrl;
        link.setAttribute(
          "aria-label",
          `Print QR tester insert for ${item.sampleCode}`,
        );
        link.textContent = "Print QR tester insert";
        tdLink.appendChild(link);
        tr.appendChild(tdLink);

        distBody.appendChild(tr);
      }
      labelCells(distBody);
    }

    renderLongevityRows(
      host.querySelector<HTMLTableSectionElement>("[data-longevity-wash-body]"),
      fresh.longevity.byWashMethod,
      (key) => WASH_LABELS[key] ?? key,
    );
    renderLongevityRows(
      host.querySelector<HTMLTableSectionElement>("[data-longevity-cure-body]"),
      fresh.longevity.byCureAge,
      (key) => CURE_LABELS[key] ?? key,
    );
    const soapBody = host.querySelector("[data-longevity-product-body]");
    if (soapBody) {
      const rows = fresh.longevity.byProduct.map((bucket) => {
        const row = document.createElement("tr");
        const heading = document.createElement("th");
        heading.scope = "row";
        heading.dataset["label"] = "Bar and wash method";
        heading.textContent = bucket.groupKey;
        row.appendChild(heading);
        for (const [label, format] of SOAP_COMPARISON_COLUMNS) {
          const cell = makeCell(format(bucket), "num");
          cell.dataset["label"] = label;
          row.appendChild(cell);
        }
        return row;
      });
      soapBody.replaceChildren(...rows);
      const scroller = soapBody.closest<HTMLElement>("[data-table-scroll]");
      if (scroller) scroller.hidden = rows.length === 0;
      const guide = host.querySelector<HTMLElement>(
        "[data-soap-comparison-guide]",
      );
      if (guide) guide.hidden = rows.length === 0;
      const empty = host.querySelector<HTMLElement>(
        "[data-soap-comparison-empty]",
      );
      if (empty) empty.hidden = rows.length > 0;
    }
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;

    const rawCogs = cogsInput?.value.trim() ?? "";
    const unitCogsMinor = rawCogs ? Number(rawCogs) : null;

    if (!pendingOperationId) {
      pendingOperationId = crypto.randomUUID();
    }

    const payload = {
      operationId: pendingOperationId,
      variantKey: variantSelect?.value ?? "",
      locationKey: locationSelect?.value ?? "",
      batchId: batchSelect?.value || null,
      quantity: Number.parseInt(quantityInput?.value ?? "1", 10),
      unitCogsMinor,
      recipientAlias: aliasInput?.value.trim() || null,
    };

    form.setAttribute("aria-busy", "true");
    if (submitButton) submitButton.disabled = true;

    try {
      const response = await fetch("/api/admin/samples", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-CSRF-Token": readCsrfToken(),
        },
        body: JSON.stringify(payload),
      });

      const body = (await response.json().catch(() => ({}))) as Partial<
        RecordSampleDistributionResult & {
          error?: { code?: string; message?: string };
        }
      >;

      if (!response.ok || !body.sample || !body.level) {
        showStatus(
          body.error?.message ||
            "Could not log sample distribution. Check current sellable stock and try again.",
          true,
        );
        return;
      }

      pendingOperationId = null;
      if (receiptCode) receiptCode.textContent = body.sample.sampleCode;
      if (receiptOnHand) {
        receiptOnHand.textContent = `${body.level.onHand} (${body.level.sellable} sellable)`;
      }
      if (receiptPrint) receiptPrint.href = body.sample.cardPrintUrl;
      if (receiptFeedback) {
        receiptFeedback.href = `/feedback?s=${encodeURIComponent(body.sample.sampleCode)}`;
      }
      if (receiptEl) receiptEl.hidden = false;

      if (aliasInput) aliasInput.value = "";
      if (quantityInput) quantityInput.value = "1";
      showStatus(
        `Sample ${body.sample.sampleCode} recorded (${body.sample.quantity} bar${body.sample.quantity === 1 ? "" : "s"} deducted).`,
      );

      const refresh = await fetch("/api/admin/samples", {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (refresh.ok) {
        const fresh = (await refresh.json()) as SamplesWorkspace;
        applyWorkspaceSnapshot(fresh);
      }
    } catch {
      showStatus(
        "Could not reach the inventory server. Retry with the same submission to preserve idempotency.",
        true,
      );
    } finally {
      form.removeAttribute("aria-busy");
      if (submitButton) submitButton.disabled = false;
    }
  });
}
