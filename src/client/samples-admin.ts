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
    'input[name="unitCogsUsd"]',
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
        ? `Sellable: ${level.sellable} of ${level.onHand} on hand (holds: ${level.held}, paid: ${level.committed}, curing: ${level.unavailable}).`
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
  cogsInput?.addEventListener("input", resetPendingOperation);

  syncBatchAndStockHint();

  const showStatus = (message: string, isError = false) => {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.dataset.state = isError ? "error" : "ok";
    statusEl.hidden = false;
    statusEl.focus();
  };

  const renderLongevityRows = (
    tbody: HTMLTableSectionElement | null,
    buckets: SamplesWorkspace["longevity"]["byWashMethod"],
    labelFn: (key: string) => string,
    includeMeans: boolean,
  ) => {
    if (!tbody) return;
    tbody.replaceChildren();
    if (!buckets.length) {
      const tr = document.createElement("tr");
      const td = makeCell("No feedback responses yet.", "admin-muted");
      td.colSpan = includeMeans ? 7 : 5;
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const bucket of buckets) {
      const tr = document.createElement("tr");
      tr.appendChild(makeCell(labelFn(bucket.groupKey)));
      tr.appendChild(makeCell(String(bucket.count), "num"));
      tr.appendChild(makeCell(String(bucket.medianDaysLasted), "num"));
      if (includeMeans) {
        tr.appendChild(makeCell(String(bucket.meanDaysLasted), "num"));
      }
      tr.appendChild(makeCell(String(bucket.medianWashesLasted), "num"));
      if (includeMeans) {
        tr.appendChild(makeCell(String(bucket.meanWashesLasted), "num"));
      }
      tr.appendChild(makeCell(formatScore(bucket.meanOverallScore), "num"));
      tbody.appendChild(tr);
    }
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
    if (kpiRate) kpiRate.textContent = `${fresh.longevity.sampleResponseRate}%`;

    const countEl = host.querySelector<HTMLElement>(
      "[data-distributions-count]",
    );
    if (countEl) {
      countEl.textContent = `${fresh.distributions.length} ${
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
        if (item.scentLabel) {
          tdProduct.appendChild(
            document.createTextNode(` — ${item.scentLabel}`),
          );
        }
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
        const badge = document.createElement("span");
        badge.className = `samples-badge ${
          item.feedbackSubmitted ? "samples-badge-ok" : "samples-badge-gold"
        }`;
        badge.textContent = item.feedbackSubmitted ? "Feedback in" : "Awaiting";
        tdStatus.appendChild(badge);
        tr.appendChild(tdStatus);

        const tdLink = document.createElement("td");
        const link = document.createElement("a");
        link.className = "samples-print-link";
        link.href = item.cardPrintUrl;
        link.textContent = "Print QR Tester Insert";
        tdLink.appendChild(link);
        tr.appendChild(tdLink);

        distBody.appendChild(tr);
      }
    }

    renderLongevityRows(
      host.querySelector<HTMLTableSectionElement>("[data-longevity-wash-body]"),
      fresh.longevity.byWashMethod,
      (key) => WASH_LABELS[key] ?? key,
      false,
    );
    renderLongevityRows(
      host.querySelector<HTMLTableSectionElement>("[data-longevity-cure-body]"),
      fresh.longevity.byCureAge,
      (key) => CURE_LABELS[key] ?? key,
      false,
    );
    renderLongevityRows(
      host.querySelector<HTMLTableSectionElement>(
        "[data-longevity-product-body]",
      ),
      fresh.longevity.byProduct,
      (key) => key,
      true,
    );
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;

    const rawCogs = cogsInput?.value.trim() ?? "";
    let unitCogsMinor: number | null = null;
    if (rawCogs) {
      const parsedUsd = Number(rawCogs);
      if (!Number.isFinite(parsedUsd) || parsedUsd < 0) {
        showStatus("Enter a valid non-negative USD COGS amount.", true);
        return;
      }
      unitCogsMinor = Math.round(parsedUsd * 100);
    }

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
