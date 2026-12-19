import {
  FIRST_ORDER_CODE,
  POINTS_FOR_FREE_BAR,
  STORAGE_METHODS,
  WASH_METHODS,
  addCartBar,
  claimFreeBarVoucher,
  confirmStandaloneFreeBarPickup,
  createGrowthPrototypeState,
  filterCatalogProducts,
  findVariant,
  formatMoney,
  generateQrSvg,
  getCardTemplateSpec,
  getGrowthMetrics,
  getHoneycombCells,
  getLineProducts,
  getSiblingScents,
  quoteCart,
  setLoyaltyPreset,
  submitTesterFeedback,
  summarizeLongevity,
  toggleStandaloneFreeBar,
} from "./model.mjs";

const VALID_VIEWS = new Set(["lines", "feedback", "rewards", "cart", "studio", "cards"]);

let state = createGrowthPrototypeState();

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function showToast(message) {
  const el = document.getElementById("global-toast");
  document.getElementById("global-toast-text").textContent = message;
  el.hidden = false;
}

function copyText(text, label) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    navigator.clipboard.writeText(text).catch(() => {});
  }
  showToast(`Copied ${label}: ${text}`);
}

function openView(viewName, { syncUrl = true } = {}) {
  const nextView = VALID_VIEWS.has(viewName) ? viewName : "lines";
  state.view = nextView;

  document.querySelectorAll("[data-view]").forEach((section) => {
    section.hidden = section.getAttribute("data-view") !== nextView;
  });

  document.querySelectorAll("[data-view-tab]").forEach((button) => {
    if (button.getAttribute("data-view-tab") === nextView) {
      button.setAttribute("aria-current", "page");
    } else {
      button.removeAttribute("aria-current");
    }
  });

  if (syncUrl && window.history && typeof window.history.replaceState === "function") {
    const url = new URL(window.location.href);
    url.searchParams.set("view", nextView);
    window.history.replaceState(null, "", url.toString());
  }

  renderAll();
}

function renderNavBadge() {
  const count = state.cart.items.reduce((sum, item) => sum + Math.max(0, item.qty), 0);
  document.getElementById("nav-cart-count").textContent = String(count);
}

/* =====================================================================
   View 1: Soap Lines -> Scents -> Formats
   ===================================================================== */
function renderLinesView() {
  const ribbon = document.getElementById("referral-welcome-ribbon");
  ribbon.hidden = !state.referralBanner.active || state.referralBanner.dismissed;

  const linesStrip = document.getElementById("lines-strip");
  linesStrip.innerHTML = state.lines
    .map((line) => {
      const lineProducts = getLineProducts(state, line.key);
      const inStockCount = lineProducts.filter((product) => product.status === "in_stock").length;
      const isSelected = state.selectedLineKey === line.key;
      return `
        <article class="line-card ${isSelected ? "is-selected" : ""}">
          <button
            type="button"
            class="line-card-trigger"
            data-select-line="${escapeHtml(line.key)}"
            aria-pressed="${String(isSelected)}"
          >
            <span class="row-between" style="width: 100%">
              <span class="line-card-title">${escapeHtml(line.title)}</span>
              <span class="badge ${inStockCount > 0 ? "badge-stock" : "badge-muted"}">
                ${inStockCount} ${inStockCount === 1 ? "scent" : "scents"}
              </span>
            </span>
            <span class="small muted">${escapeHtml(line.tagline)}</span>
          </button>
          <div class="scent-shortcut-list" role="group" aria-label="${escapeHtml(line.title)} scent shortcuts">
            ${lineProducts
              .map(
                (product) => `
                  <button
                    type="button"
                    class="chip-btn"
                    data-jump-scent="${escapeHtml(product.productKey)}"
                    aria-current="${String(state.selectedProductKey === product.productKey)}"
                  >
                    ${escapeHtml(product.scentLabel)}
                  </button>
                `,
              )
              .join("")}
          </div>
        </article>
      `;
    })
    .join("");

  const storyHost = document.getElementById("active-line-story");
  const selectedLine =
    state.selectedLineKey === "all"
      ? null
      : state.lines.find((line) => line.key === state.selectedLineKey) ?? null;
  if (selectedLine) {
    storyHost.hidden = false;
    storyHost.innerHTML = `
      <div class="stack-sm">
        <div class="row-between">
          <div>
            <p class="eyebrow">Base Formula Line &middot; /goods/lines/${escapeHtml(selectedLine.key)}</p>
            <h2>${escapeHtml(selectedLine.title)}</h2>
          </div>
          <button type="button" class="btn btn-secondary btn-sm" id="btn-inline-all-lines">View all 6 lines</button>
        </div>
        <p class="small">${escapeHtml(selectedLine.story)}</p>
        <div class="row-wrap">
          ${selectedLine.highlights.map((item) => `<span class="badge badge-gold">${escapeHtml(item)}</span>`).join("")}
        </div>
      </div>
    `;
    storyHost.querySelector("#btn-inline-all-lines").addEventListener("click", () => {
      state.selectedLineKey = "all";
      renderLinesView();
    });
  } else {
    storyHost.hidden = true;
    storyHost.innerHTML = "";
  }

  const filtered = filterCatalogProducts(state, {
    lineKey: state.selectedLineKey,
    query: state.searchQuery,
  });

  document.getElementById("catalog-results-heading").textContent = selectedLine
    ? `${selectedLine.title} Scents`
    : state.searchQuery.trim()
      ? `Search results for "${state.searchQuery.trim()}"`
      : "All Six Soap Lines";
  document.getElementById("catalog-results-count").textContent = `${filtered.length} ${
    filtered.length === 1 ? "scent" : "scents"
  }`;

  if (filtered.length > 0 && !filtered.some((item) => item.productKey === state.selectedProductKey)) {
    state.selectedProductKey = filtered[0].productKey;
    state.selectedVariantKey = filtered[0].variants[0].variantKey;
  }

  const scentGrid = document.getElementById("scent-grid");
  if (!filtered.length) {
    scentGrid.innerHTML = `<div class="notice">No soaps matched that filter. Try clearing the search or choosing another line.</div>`;
  } else {
    scentGrid.innerHTML = filtered
      .map((product) => {
        const line = state.lines.find((entry) => entry.key === product.lineKey);
        const barVariant = product.variants[0];
        const totalStock = product.variants.reduce((sum, variant) => sum + variant.stock, 0);
        const isActive = product.productKey === state.selectedProductKey;
        return `
          <article class="scent-card ${isActive ? "is-active" : ""}">
            <div class="row-between">
              <span class="badge badge-gold">${escapeHtml(product.merchandising.badge)}</span>
              <span class="badge ${totalStock > 0 ? "badge-stock" : "badge-muted"}">
                ${totalStock > 0 ? `${totalStock} in stock` : "Curing next batch"}
              </span>
            </div>
            <div>
              <p class="small muted">${escapeHtml(line?.title ?? "")}</p>
              <h3>${escapeHtml(product.scentLabel)}</h3>
              <p class="small muted" style="margin-top: 0.25rem">${escapeHtml(product.merchandising.hook)}</p>
            </div>
            <div class="row-wrap">
              ${product.merchandising.notes
                .map((note) => `<span class="badge badge-muted">${escapeHtml(note)}</span>`)
                .join("")}
            </div>
            <div class="stack-sm">
              ${[
                ["Lather", product.merchandising.scores.lather],
                ["Comfort", product.merchandising.scores.comfort],
                ["Scent", product.merchandising.scores.scent],
              ]
                .map(
                  ([label, score]) => `
                    <div class="meter-row">
                      <span>${escapeHtml(label)}</span>
                      <div class="meter-track" aria-hidden="true">
                        <div class="meter-fill" style="width: ${score * 10}%"></div>
                      </div>
                      <span>${score}/10</span>
                    </div>
                  `,
                )
                .join("")}
            </div>
            <div class="row-wrap" style="margin-top: auto">
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                data-inspect-product="${escapeHtml(product.productKey)}"
              >
                Inspect Formats
              </button>
              <button
                type="button"
                class="btn btn-sm"
                data-quick-add-variant="${escapeHtml(barVariant.variantKey)}"
                ${barVariant.stock <= 0 ? "disabled" : ""}
              >
                ${barVariant.stock > 0 ? `Add 4 oz Bar (${formatMoney(barVariant.priceMinor)})` : "Coming Soon"}
              </button>
            </div>
          </article>
        `;
      })
      .join("");
  }

  renderScentDetail();
}

function renderScentDetail() {
  const detailHost = document.getElementById("scent-detail-body");
  const product =
    state.products.find((item) => item.productKey === state.selectedProductKey) ?? state.products[0];
  const line = state.lines.find((entry) => entry.key === product.lineKey);
  const siblings = getSiblingScents(state, product.productKey);
  const selectedVariant =
    product.variants.find((variant) => variant.variantKey === state.selectedVariantKey) ??
    product.variants[0];
  state.selectedVariantKey = selectedVariant.variantKey;

  detailHost.innerHTML = `
    <p class="eyebrow">Home / Goods / ${escapeHtml(line?.title ?? "")}</p>
    <h2 id="detail-product-title">${escapeHtml(product.title)}</h2>
    <p class="small muted">${escapeHtml(product.summary)}</p>

    ${
      siblings.length >= 2
        ? `
      <div class="stack-sm">
        <p class="small"><strong>Same-line scent switcher (${escapeHtml(line?.title ?? "")}):</strong></p>
        <div class="row-wrap" role="group" aria-label="Switch scents in ${escapeHtml(line?.title ?? "")}">
          ${siblings
            .map(
              (sibling) => `
                <button
                  type="button"
                  class="chip-btn"
                  data-switch-sibling="${escapeHtml(sibling.productKey)}"
                  aria-current="${String(sibling.productKey === product.productKey)}"
                >
                  ${escapeHtml(sibling.scentLabel)}
                </button>
              `,
            )
            .join("")}
        </div>
      </div>
    `
        : ""
    }

    <div class="stack-sm">
      <p class="small"><strong>Choose your format:</strong></p>
      <div class="format-grid">
        ${product.variants
          .map(
            (variant) => `
              <button
                type="button"
                class="format-btn"
                data-select-format="${escapeHtml(variant.variantKey)}"
                aria-pressed="${String(variant.variantKey === selectedVariant.variantKey)}"
              >
                <strong>${escapeHtml(variant.label)}</strong>
                <span class="small muted">${formatMoney(variant.priceMinor)} &middot; ${
                  variant.stock > 0 ? `${variant.stock} ready` : "Curing"
                }</span>
              </button>
            `,
          )
          .join("")}
      </div>
      <p class="small muted">SKU: <code>${escapeHtml(selectedVariant.sku)}</code></p>
    </div>

    <div class="stack-sm">
      <p class="small"><strong>Reviewed public ingredients:</strong></p>
      <p class="small muted">${escapeHtml(product.ingredients.join(", "))}.</p>
    </div>

    <div class="row-wrap">
      <button
        type="button"
        class="btn"
        id="btn-detail-add-cart"
        data-add-variant="${escapeHtml(selectedVariant.variantKey)}"
        ${selectedVariant.stock <= 0 ? "disabled" : ""}
      >
        ${
          selectedVariant.stock > 0
            ? `Add ${escapeHtml(selectedVariant.label)} (${formatMoney(selectedVariant.priceMinor)})`
            : "Curing — Notify Next Batch"
        }
      </button>
      <button type="button" class="btn btn-secondary" data-go-view="cart">View Cart</button>
    </div>
  `;
}

/* =====================================================================
   View 2: Mobile 60-Second QR Tester Feedback
   ===================================================================== */
function buildStaticFeedbackControls() {
  const select = document.getElementById("fb-product-select");
  select.innerHTML = state.products
    .flatMap((product) =>
      product.variants.map(
        (variant) =>
          `<option value="${escapeHtml(product.productKey)}|${escapeHtml(variant.variantKey)}">${escapeHtml(
            product.title,
          )} · ${escapeHtml(variant.label)}</option>`,
      ),
    )
    .join("");

  document.getElementById("fb-wash-methods").innerHTML = WASH_METHODS.map(
    (method, idx) => `
      <label class="radio-pill">
        <input type="radio" name="washMethod" value="${escapeHtml(method.id)}" ${idx === 0 ? "checked" : ""} />
        <span>${escapeHtml(method.label)}</span>
      </label>
    `,
  ).join("");

  document.getElementById("fb-storage-methods").innerHTML = STORAGE_METHODS.map(
    (method, idx) => `
      <label class="radio-pill">
        <input type="radio" name="storageMethod" value="${escapeHtml(method.id)}" ${idx === 0 ? "checked" : ""} />
        <span>${escapeHtml(method.label)}</span>
      </label>
    `,
  ).join("");

  const defaults = { comfortScore: 8, latherScore: 9, scentScore: 8, overallScore: 9 };
  document.querySelectorAll("[data-rating-group]").forEach((host) => {
    const name = host.getAttribute("data-rating-group");
    const defaultValue = defaults[name] ?? 8;
    host.innerHTML = Array.from({ length: 10 }, (_, idx) => {
      const score = idx + 1;
      return `
        <label class="rating-cell">
          <input type="radio" name="${escapeHtml(name)}" value="${score}" ${
            score === defaultValue ? "checked" : ""
          } />
          <span>${score}</span>
        </label>
      `;
    }).join("");
  });
}

function renderFeedbackView() {
  const pillsHost = document.getElementById("sample-qr-pills");
  const currentCode = document.getElementById("fb-sample-code").value.trim().toUpperCase();
  pillsHost.innerHTML = [
    ...state.samples.map((sample) => {
      const product = state.products.find((item) => item.productKey === sample.productKey);
      return `
        <button
          type="button"
          class="chip-btn"
          data-prefill-sample="${escapeHtml(sample.sampleCode)}"
          aria-pressed="${String(currentCode === sample.sampleCode)}"
        >
          ${escapeHtml(sample.sampleCode)} &middot; ${escapeHtml(product?.scentLabel ?? "")}${
            sample.submitted ? " (Done)" : ""
          }
        </button>
      `;
    }),
    `<button type="button" class="chip-btn" data-prefill-sample="" aria-pressed="${String(currentCode === "")}">Direct visit (no QR)</button>`,
  ].join("");

  const receiptHost = document.getElementById("feedback-receipt");
  if (state.lastFeedbackReceipt) {
    const r = state.lastFeedbackReceipt;
    receiptHost.hidden = false;
    document.getElementById("receipt-balance-pill").textContent = `${r.balanceAfter} / ${POINTS_FOR_FREE_BAR} pts`;
    document.getElementById("receipt-summary-copy").textContent =
      `Recorded ${r.entry.productTitle} (${r.entry.daysLasted} days, rated ${r.entry.overallScore}/10). Credited +${r.pointsAwarded} Hive Points endowed progress with immutable FTC sample record.`;
    document.getElementById("receipt-promo-code").textContent = r.promoCode;
    document.getElementById("receipt-referral-url").textContent = r.referralUrl;
  } else {
    receiptHost.hidden = true;
  }
}

/* =====================================================================
   View 3: Hybrid Hive Points & 5-Cell Honeycomb Card
   ===================================================================== */
function buildHoneycombSvg(points) {
  const cells = getHoneycombCells(points);
  const hexPoints = (cx, cy, r) => {
    const coords = [];
    for (let i = 0; i < 6; i += 1) {
      const angle = ((60 * i - 30) * Math.PI) / 180;
      coords.push(`${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`);
    }
    return coords.join(" ");
  };

  const defs = [];
  const shapes = [];
  const r = 44;
  const cy = 62;

  cells.forEach((cell, idx) => {
    const cx = 62 + idx * 104;
    const poly = hexPoints(cx, cy, r);
    const clipId = `hex-clip-${cell.index}`;
    const topY = cy - r;
    const totalH = r * 2;
    const fillH = (totalH * cell.percent) / 100;
    const fillY = topY + (totalH - fillH);

    defs.push(`<clipPath id="${clipId}"><polygon points="${poly}" /></clipPath>`);
    shapes.push(`
      <g>
        <polygon points="${poly}" fill="#f8eed9" stroke="#8a5607" stroke-width="2.5" />
        ${
          fillH > 0
            ? `<rect x="${cx - r}" y="${fillY.toFixed(1)}" width="${r * 2}" height="${fillH.toFixed(
                1,
              )}" fill="#fae3b2" clip-path="url(#${clipId})" />
               <rect x="${cx - r}" y="${fillY.toFixed(1)}" width="${r * 2}" height="${Math.min(
                 fillH,
                 8,
               ).toFixed(1)}" fill="#d89b2b" clip-path="url(#${clipId})" />`
            : ""
        }
        <polygon points="${poly}" fill="none" stroke="${
          cell.fill === "full" ? "#994a04" : "#8a5607"
        }" stroke-width="${cell.fill === "full" ? "3" : "2"}" />
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="16" font-weight="800" fill="#1f1711">
          ${cell.pointsInCell > 0 ? cell.pointsInCell : "--"}
        </text>
        <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#5b4c3f">
          ${cell.fill === "full" ? "FULL" : cell.fill === "half" ? "HALF" : cell.fill === "partial" ? `${cell.percent}%` : "OPEN"}
        </text>
      </g>
    `);
  });

  const unlocked = points >= POINTS_FOR_FREE_BAR;
  return `
    <svg viewBox="0 0 650 124" role="img" aria-label="5-cell Honeycomb loyalty card showing ${points} of ${POINTS_FOR_FREE_BAR} Hive Points">
      <defs>${defs.join("")}</defs>
      ${shapes.join("")}
      <g transform="translate(534, 24)">
        <rect width="108" height="76" rx="12" fill="${unlocked ? "#24573b" : "#f8eed9"}" stroke="${
          unlocked ? "#24573b" : "#8a5607"
        }" stroke-width="2" />
        <text x="54" y="33" text-anchor="middle" font-size="12" font-weight="800" fill="${
          unlocked ? "#ffffff" : "#1f1711"
        }">FREE 4 oz</text>
        <text x="54" y="51" text-anchor="middle" font-size="12" font-weight="800" fill="${
          unlocked ? "#fae3b2" : "#994a04"
        }">${unlocked ? "UNLOCKED" : "BAR @ 500"}</text>
      </g>
    </svg>
  `;
}

function renderRewardsView() {
  const pts = state.loyalty.points;
  document.querySelectorAll("[data-loyalty-preset]").forEach((btn) => {
    btn.setAttribute("aria-pressed", String(Number(btn.getAttribute("data-loyalty-preset")) === pts));
  });

  document.getElementById("rewards-balance-heading").textContent = `${pts} / ${POINTS_FOR_FREE_BAR} Hive Points`;
  const statusBadge = document.getElementById("rewards-status-badge");
  const progressCopy = document.getElementById("rewards-progress-copy");
  if (pts >= POINTS_FOR_FREE_BAR) {
    statusBadge.textContent = "Free Bar Ready to Claim!";
    statusBadge.className = "badge badge-stock";
    progressCopy.textContent =
      "All 5 honeycomb cells are filled! Claim your single-use Free Bar Voucher below and apply it in Cart for $0.00 local pickup.";
  } else if (pts === 50) {
    statusBadge.textContent = "Endowed Progress (Cell 1 Half-Full)";
    statusBadge.className = "badge badge-gold";
    progressCopy.textContent =
      "Your +50 pt tester feedback head start fills half of Cell 1 before your first paid bar. 450 pts remaining for a Free 4 oz Bar.";
  } else if (pts > 0) {
    statusBadge.textContent = `${Math.round((pts / POINTS_FOR_FREE_BAR) * 100)}% Toward Free Bar`;
    statusBadge.className = "badge badge-gold";
    progressCopy.textContent = `Each full-size 4 oz bar earns 100 Hive Points. Earn ${
      POINTS_FOR_FREE_BAR - pts
    } more points to unlock your next Free 4 oz Bar.`;
  } else {
    statusBadge.textContent = "0 / 5 Honeycomb Cells";
    statusBadge.className = "badge badge-muted";
    progressCopy.textContent =
      "Earn +100 Hive Points per paid 4 oz bar — or submit a 60-second tester feedback card for an immediate +50 pt head start.";
  }

  document.getElementById("honeycomb-svg-host").innerHTML = buildHoneycombSvg(pts);

  const claimBtn = document.getElementById("btn-claim-free-bar");
  claimBtn.disabled = pts < POINTS_FOR_FREE_BAR;
  claimBtn.textContent =
    pts >= POINTS_FOR_FREE_BAR
      ? "Claim Your Free Bar Voucher (500 pts)"
      : `Redeem Free Bar (need ${POINTS_FOR_FREE_BAR - pts} more pts)`;

  const activeVouchers = state.loyalty.vouchers.filter((voucher) => voucher.state === "active");
  document.getElementById("vouchers-count-pill").textContent = `${activeVouchers.length} active`;
  const vouchersHost = document.getElementById("vouchers-list");
  if (!state.loyalty.vouchers.length) {
    vouchersHost.innerHTML = `<p class="small muted">No vouchers claimed yet. Switch preset to 500 pts and click Claim to mint a single-use Free Bar voucher.</p>`;
  } else {
    vouchersHost.innerHTML = state.loyalty.vouchers
      .map(
        (voucher) => `
          <div class="cart-item-row">
            <div>
              <strong><code>${escapeHtml(voucher.code)}</code></strong>
              <p class="small muted">Free 4 oz Bar (up to ${formatMoney(voucher.maxValueMinor)})</p>
            </div>
            <div class="row-wrap">
              <span class="badge ${voucher.state === "active" ? "badge-stock" : "badge-muted"}">
                ${escapeHtml(voucher.state)}
              </span>
              ${
                voucher.state === "active"
                  ? `<button type="button" class="btn btn-sm" data-use-voucher="${escapeHtml(
                      voucher.code,
                    )}">Apply to Cart ($0)</button>`
                  : ""
              }
            </div>
          </div>
        `,
      )
      .join("");
  }

  document.getElementById("rewards-referral-url").textContent =
    `https://thetruehive.com/r/${state.loyalty.referralCode}`;

  const ledgerHost = document.getElementById("loyalty-ledger-list");
  if (!state.loyalty.ledger.length) {
    ledgerHost.innerHTML = `<li class="muted small">No ledger entries yet for a fresh 0-point account.</li>`;
  } else {
    ledgerHost.innerHTML = state.loyalty.ledger
      .map(
        (entry) => `
          <li>
            <div>
              <strong>${escapeHtml(entry.reason)}</strong>
              <p class="small muted">${escapeHtml(entry.time)} &middot; Balance after: ${entry.balanceAfter} pts</p>
            </div>
            <span class="badge ${entry.pointsDelta > 0 ? "badge-stock" : "badge-gold"}">
              ${entry.pointsDelta > 0 ? "+" : ""}${entry.pointsDelta} pts
            </span>
          </li>
        `,
      )
      .join("");
  }
}

/* =====================================================================
   View 4: Cart Quote Simulator
   ===================================================================== */
function buildCartQuickAddSelect() {
  const select = document.getElementById("cart-quick-add");
  select.innerHTML = state.products
    .filter((product) => product.status === "in_stock")
    .flatMap((product) =>
      product.variants.map(
        (variant) =>
          `<option value="${escapeHtml(variant.variantKey)}">${escapeHtml(product.scentLabel)} · ${escapeHtml(
            variant.label,
          )} (${formatMoney(variant.priceMinor)})</option>`,
      ),
    )
    .join("");
}

function renderCartView() {
  const quote = quoteCart(state);

  const nudgeEl = document.getElementById("cart-bundle-nudge");
  if (quote.bundleNudge) {
    nudgeEl.hidden = false;
    document.getElementById("cart-bundle-nudge-text").textContent = quote.bundleNudge.message;
  } else {
    nudgeEl.hidden = true;
  }

  const stackingEl = document.getElementById("cart-stacking-notice");
  if (quote.stackingBlocked) {
    stackingEl.hidden = false;
    stackingEl.textContent = quote.stackingMessage;
  } else {
    stackingEl.hidden = true;
  }

  const invalidEl = document.getElementById("cart-invalid-promo");
  if (quote.invalidPromoCode) {
    invalidEl.hidden = false;
    invalidEl.textContent = quote.invalidPromoMessage;
  } else {
    invalidEl.hidden = true;
  }

  const pickupReceiptEl = document.getElementById("cart-pickup-receipt");
  if (state.cart.lastConfirmedPickup) {
    const rec = state.cart.lastConfirmedPickup;
    pickupReceiptEl.hidden = false;
    pickupReceiptEl.textContent = `Confirmed Free Reward Pickup ${rec.orderCode} (${rec.itemLabel}) via ${rec.voucherCode} — Total $0.00. Ready to book local pickup at ${rec.pickupLocation}.`;
  } else {
    pickupReceiptEl.hidden = true;
  }

  const itemsHost = document.getElementById("cart-items-host");
  if (!quote.lines.length) {
    itemsHost.innerHTML = `<div class="notice">Your cart is empty. Add a 4 oz bar above or browse Soap Lines.</div>`;
  } else {
    itemsHost.innerHTML = quote.lines
      .map(
        (line) => `
          <div class="cart-item-row">
            <div>
              <strong>${escapeHtml(line.title)}</strong>
              <p class="small muted">${escapeHtml(line.label)} &middot; ${formatMoney(line.unitPriceMinor)} each</p>
            </div>
            <div class="row-wrap">
              <div class="stepper">
                <button
                  type="button"
                  data-cart-dec="${escapeHtml(line.variantKey)}"
                  aria-label="Decrease quantity of ${escapeHtml(line.scentLabel)} ${escapeHtml(line.label)}"
                >&minus;</button>
                <output aria-label="Quantity for ${escapeHtml(line.scentLabel)} ${escapeHtml(line.label)}">${
                  line.qty
                }</output>
                <button
                  type="button"
                  data-cart-inc="${escapeHtml(line.variantKey)}"
                  aria-label="Increase quantity of ${escapeHtml(line.scentLabel)} ${escapeHtml(line.label)}"
                >+</button>
              </div>
              <strong style="min-width: 4.2rem; text-align: right">${formatMoney(line.lineTotalMinor)}</strong>
            </div>
          </div>
        `,
      )
      .join("");
  }

  document.getElementById("cart-promo-input").value = state.cart.promoCode;
  document.getElementById("cart-referral-cookie").checked = state.cart.referralApplied;

  const quickCodes = document.getElementById("cart-quick-codes");
  const activeVouchers = state.loyalty.vouchers.filter((voucher) => voucher.state === "active");
  quickCodes.innerHTML = [
    `<button type="button" class="chip-btn" data-quick-code="FIRST25">Try FIRST25 (25% off)</button>`,
    `<button type="button" class="chip-btn" data-quick-code="HIVE-7K4M">Try HIVE-7K4M (Referral 25%)</button>`,
    ...activeVouchers.map(
      (voucher) =>
        `<button type="button" class="chip-btn" data-quick-code="${escapeHtml(voucher.code)}">Apply ${escapeHtml(
          voucher.code,
        )}</button>`,
    ),
  ].join("");

  const freeBtn = document.getElementById("btn-standalone-free-bar");
  freeBtn.setAttribute("aria-pressed", String(state.cart.standaloneFreeBarMode));
  freeBtn.textContent = state.cart.standaloneFreeBarMode
    ? "Exit $0 Free Bar Pickup"
    : "Enable $0 Free Bar Pickup";

  document.getElementById("quote-subtotal").textContent = formatMoney(quote.subtotalMinor);
  document.getElementById("quote-discount-label").textContent = quote.appliedDiscount
    ? quote.appliedDiscount.label
    : "Promotion / bundle";
  document.getElementById("quote-discount").textContent =
    quote.discountMinor > 0 ? formatMoney(-quote.discountMinor) : "$0.00";
  document.getElementById("quote-tax").textContent = quote.isStandaloneFreePickup
    ? "$0.00 (Free Reward Pickup)"
    : "Calculated at checkout";
  document.getElementById("quote-total").textContent = formatMoney(quote.totalMinor);

  const promoBadge = document.getElementById("quote-promo-badge");
  if (quote.appliedDiscount) {
    promoBadge.textContent = quote.appliedDiscount.code;
    promoBadge.className = "badge badge-stock";
  } else {
    promoBadge.textContent = "No discount";
    promoBadge.className = "badge badge-muted";
  }

  const checkoutBtn = document.getElementById("btn-cart-checkout");
  checkoutBtn.textContent = quote.checkoutActionLabel;
  checkoutBtn.disabled = quote.lines.length === 0;
  checkoutBtn.className = quote.isStandaloneFreePickup ? "btn btn-forest" : "btn";
}

/* =====================================================================
   View 5: Private Studio Growth & Longevity Tab
   ===================================================================== */
function renderStudioView() {
  const metrics = getGrowthMetrics(state);
  const longevity = summarizeLongevity(state);

  const kpis = [
    { label: "30-day repeat buyer retention", value: `${metrics.retention30DayPct}%`, note: "PostgreSQL cohort query" },
    { label: "60-day retention rate", value: `${metrics.retention60DayPct}%`, note: "Past ~3–4 wk bar depletion" },
    { label: "Sample-to-feedback conversion", value: `${metrics.sampleToFeedbackPct}%`, note: `${metrics.totalFeedbackCount} logged surveys` },
    { label: "Referral conversion rate", value: `${metrics.referralConversionPct}%`, note: `${metrics.activeAmbassadors} active ambassadors` },
    { label: "Free reward bars redeemed", value: String(metrics.freeBarsRedeemed), note: `${metrics.activeVoucherCount} active voucher(s)` },
    {
      label: "Order-1 net contribution (bundle ref)",
      value: `+${formatMoney(metrics.netOrder1ContributionMinor)}`,
      note: "Protected by anti-stacking",
    },
  ];

  document.getElementById("studio-kpi-grid").innerHTML = kpis
    .map(
      (kpi) => `
        <article class="kpi-card">
          <span class="small muted">${escapeHtml(kpi.label)}</span>
          <span class="kpi-value">${escapeHtml(kpi.value)}</span>
          <span class="small muted">${escapeHtml(kpi.note)}</span>
        </article>
      `,
    )
    .join("");

  document.getElementById("studio-wash-tbody").innerHTML = longevity.byWashMethod
    .map(
      (row) => `
        <tr>
          <td><strong>${escapeHtml(row.label)}</strong></td>
          <td class="num">${row.samples}</td>
          <td class="num">${row.avgDays} d</td>
          <td class="num">${row.avgWashes}</td>
          <td class="num">${row.avgOverall}/10</td>
        </tr>
      `,
    )
    .join("");

  document.getElementById("studio-cure-tbody").innerHTML = longevity.byCureAge
    .map(
      (row) => `
        <tr>
          <td><strong>${escapeHtml(row.label)}</strong></td>
          <td class="num">${row.samples}</td>
          <td class="num">${row.avgDays} d</td>
          <td class="num">${row.avgWashes}</td>
          <td class="num">${row.avgOverall}/10</td>
        </tr>
      `,
    )
    .join("");

  document.getElementById("studio-ledger-tbody").innerHTML = longevity.rows
    .map(
      (row) => `
        <tr>
          <td><code>${escapeHtml(row.sampleCode)}</code></td>
          <td>${escapeHtml(row.productTitle)}</td>
          <td>${escapeHtml(row.washLabel)} &middot; ${escapeHtml(row.storageLabel)}</td>
          <td class="num">${row.cureAgeWeeks} wk</td>
          <td class="num">${row.daysLasted} d / ${row.washesLasted}</td>
          <td class="num"><strong>${row.overallScore}/10</strong></td>
          <td>
            <span class="badge badge-gold">Free Sample</span>
            <span class="badge ${row.publicQuoteConsent ? "badge-stock" : "badge-muted"}">
              ${row.publicQuoteConsent ? "Quote consented" : "Private only"}
            </span>
          </td>
        </tr>
      `,
    )
    .join("");

  document.getElementById("studio-quote-count").textContent = `${longevity.consentedQuotes.length} approved`;
  document.getElementById("studio-quotes-grid").innerHTML = longevity.consentedQuotes
    .map(
      (quote) => `
        <blockquote class="quote-card" style="margin: 0">
          <div class="row-between">
            <span class="badge badge-gold">${escapeHtml(quote.disclosureLabel)}</span>
            <span class="small muted">${quote.overallScore}/10 &middot; lasted ${quote.daysLasted} days</span>
          </div>
          <p>&ldquo;${escapeHtml(quote.notes)}&rdquo;</p>
          <p class="small muted">&mdash; Anonymous tester, ${escapeHtml(quote.productTitle)}</p>
        </blockquote>
      `,
    )
    .join("");
}

/* =====================================================================
   View 6: Printable 10-Up 3.5" x 2.0" QR Business Cards
   ===================================================================== */
function renderCardFrontHtml(spec) {
  return `
    <article class="biz-card biz-card-front">
      <div class="row-between">
        <span class="biz-card-title" style="font-weight: 800; font-size: 1rem">${escapeHtml(spec.frontTitle)}</span>
        <svg viewBox="0 0 32 32" width="26" height="26" fill="none" aria-hidden="true">
          <path d="m16 2.5 11.5 6.75v13.5L16 29.5 4.5 22.75V9.25Z" stroke="#fae3b2" stroke-width="2" />
          <path d="m16 8 6.5 3.8v7.6L16 23.2l-6.5-3.8v-7.6Z" fill="#fae3b2" opacity="0.28" />
        </svg>
      </div>
      <p style="font-size: 0.82rem; color: #fae3b2">${escapeHtml(spec.frontSubtitle)}</p>
      <p style="font-size: 0.72rem; opacity: 0.9">${escapeHtml(spec.frontFooter)}</p>
    </article>
  `;
}

function renderCardBackHtml(spec, qrSvg) {
  return `
    <article class="biz-card biz-card-back">
      <div class="biz-card-copy">
        <p class="eyebrow" style="margin: 0; font-size: 0.64rem">${escapeHtml(spec.label)}</p>
        <h3>${escapeHtml(spec.backHeadline)}</h3>
        <p>${escapeHtml(spec.backBody)}</p>
        <p class="biz-card-disclosure">${escapeHtml(spec.disclosure)}</p>
      </div>
      <div class="biz-card-qr">
        ${qrSvg}
        <span>${escapeHtml(spec.codeValue)}</span>
      </div>
    </article>
  `;
}

function renderCardsView() {
  const spec = getCardTemplateSpec(state.cards.template, {
    sampleCode: state.cards.sampleCode,
    referralCode: state.cards.referralCode,
  });
  const qrSvg = generateQrSvg(spec.url, `${spec.label} QR code for ${spec.url}`);

  document.querySelectorAll('input[name="cardTemplate"]').forEach((radio) => {
    radio.checked = radio.value === state.cards.template;
  });

  const codeInput = document.getElementById("card-code-input");
  const codeLabel = document.getElementById("card-code-label");
  if (state.cards.template === "general") {
    codeLabel.textContent = "Promotional code on General card";
    codeInput.value = FIRST_ORDER_CODE;
    codeInput.disabled = true;
  } else if (state.cards.template === "tester") {
    codeLabel.textContent = "Sample QR token embedded in /feedback?s=";
    codeInput.value = state.cards.sampleCode;
    codeInput.disabled = false;
  } else {
    codeLabel.textContent = "Ambassador referral code embedded in /r/";
    codeInput.value = state.cards.referralCode;
    codeInput.disabled = false;
  }

  document.getElementById("card-side-select").value = state.cards.side;
  document.getElementById("card-target-url").textContent = spec.url;

  document.getElementById("card-closeup-pair").innerHTML =
    renderCardFrontHtml(spec) + renderCardBackHtml(spec, qrSvg);

  const singleCardHtml =
    state.cards.side === "front" ? renderCardFrontHtml(spec) : renderCardBackHtml(spec, qrSvg);
  document.getElementById("card-sheet-10up").innerHTML = Array.from(
    { length: spec.sheetCards },
    () => singleCardHtml,
  ).join("");
}

function renderAll() {
  renderNavBadge();
  renderLinesView();
  renderFeedbackView();
  renderRewardsView();
  renderCartView();
  renderStudioView();
  renderCardsView();
}

/* =====================================================================
   Event Binding
   ===================================================================== */
function bindEvents() {
  document.getElementById("btn-close-toast").addEventListener("click", () => {
    document.getElementById("global-toast").hidden = true;
  });

  document.getElementById("btn-reset").addEventListener("click", () => {
    const currentView = state.view;
    state = createGrowthPrototypeState();
    state.view = currentView;
    buildStaticFeedbackControls();
    document.getElementById("catalog-search-input").value = "";
    document.getElementById("fb-sample-code").value = "SMP-4K9R";
    document.getElementById("fb-notes").value = "";
    document.getElementById("fb-notes-counter").textContent = "0 / 500 characters";
    document.getElementById("fb-public-consent").checked = false;
    document.getElementById("feedback-error").hidden = true;
    showToast("Reset fictional Growth Engine studio state.");
    openView(currentView, { syncUrl: false });
  });

  document.querySelectorAll("[data-view-tab]").forEach((btn) => {
    btn.addEventListener("click", () => openView(btn.getAttribute("data-view-tab")));
  });

  document.addEventListener("click", (event) => {
    const goView = event.target.closest("[data-go-view]");
    if (goView) {
      event.preventDefault();
      openView(goView.getAttribute("data-go-view"));
      return;
    }

    const lineTrigger = event.target.closest("[data-select-line]");
    if (lineTrigger) {
      const key = lineTrigger.getAttribute("data-select-line");
      state.selectedLineKey = state.selectedLineKey === key ? "all" : key;
      renderLinesView();
      return;
    }

    const jumpScent = event.target.closest("[data-jump-scent]");
    if (jumpScent) {
      const productKey = jumpScent.getAttribute("data-jump-scent");
      const product = state.products.find((item) => item.productKey === productKey);
      if (product) {
        state.selectedLineKey = product.lineKey;
        state.selectedProductKey = product.productKey;
        state.selectedVariantKey = product.variants[0].variantKey;
        renderLinesView();
      }
      return;
    }

    const inspectProd = event.target.closest("[data-inspect-product]");
    if (inspectProd) {
      const productKey = inspectProd.getAttribute("data-inspect-product");
      const product = state.products.find((item) => item.productKey === productKey);
      if (product) {
        state.selectedProductKey = product.productKey;
        state.selectedVariantKey = product.variants[0].variantKey;
        renderLinesView();
      }
      return;
    }

    const switchSibling = event.target.closest("[data-switch-sibling]");
    if (switchSibling) {
      const productKey = switchSibling.getAttribute("data-switch-sibling");
      const product = state.products.find((item) => item.productKey === productKey);
      if (product) {
        state.selectedProductKey = product.productKey;
        state.selectedVariantKey = product.variants[0].variantKey;
        renderLinesView();
      }
      return;
    }

    const selectFormat = event.target.closest("[data-select-format]");
    if (selectFormat) {
      state.selectedVariantKey = selectFormat.getAttribute("data-select-format");
      renderScentDetail();
      return;
    }

    const addVariantBtn = event.target.closest("[data-quick-add-variant], [data-add-variant]");
    if (addVariantBtn) {
      const key =
        addVariantBtn.getAttribute("data-quick-add-variant") ||
        addVariantBtn.getAttribute("data-add-variant");
      const found = findVariant(state, key);
      if (found && found.variant.stock > 0) {
        state.cart.standaloneFreeBarMode = false;
        addCartBar(state, key, 1);
        renderNavBadge();
        renderCartView();
        showToast(`Added ${found.product.scentLabel} (${found.variant.label}) to cart.`);
      }
      return;
    }

    const prefillSample = event.target.closest("[data-prefill-sample]");
    if (prefillSample) {
      const code = prefillSample.getAttribute("data-prefill-sample");
      document.getElementById("fb-sample-code").value = code;
      const sample = state.samples.find((item) => item.sampleCode === code);
      if (sample) {
        document.getElementById("fb-product-select").value = `${sample.productKey}|${sample.variantKey}`;
      }
      document.getElementById("feedback-error").hidden = true;
      renderFeedbackView();
      return;
    }

    const presetBtn = event.target.closest("[data-loyalty-preset]");
    if (presetBtn) {
      const points = Number(presetBtn.getAttribute("data-loyalty-preset"));
      setLoyaltyPreset(state, points);
      renderRewardsView();
      showToast(`Switched Honeycomb demo balance to ${points} Hive Points.`);
      return;
    }

    const useVoucherBtn = event.target.closest("[data-use-voucher]");
    if (useVoucherBtn) {
      const code = useVoucherBtn.getAttribute("data-use-voucher");
      state.cart.promoCode = "";
      state.cart.referralApplied = false;
      state.cart.standaloneFreeBarMode = true;
      state.cart.freeBarVoucherCode = code;
      const primaryKey = state.cart.items[0]?.variantKey ?? "the-true-soap-vanilla-4oz-bar";
      state.cart.items = [{ variantKey: primaryKey, qty: 1 }];
      openView("cart");
      showToast(`Applied ${code} for $0.00 Free Bar local pickup.`);
      return;
    }

    const decBtn = event.target.closest("[data-cart-dec]");
    if (decBtn) {
      const key = decBtn.getAttribute("data-cart-dec");
      addCartBar(state, key, -1);
      renderNavBadge();
      renderCartView();
      document.querySelector(`[data-cart-dec="${CSS.escape(key)}"]`)?.focus();
      return;
    }

    const incBtn = event.target.closest("[data-cart-inc]");
    if (incBtn) {
      const key = incBtn.getAttribute("data-cart-inc");
      addCartBar(state, key, 1);
      renderNavBadge();
      renderCartView();
      document.querySelector(`[data-cart-inc="${CSS.escape(key)}"]`)?.focus();
      return;
    }

    const quickCodeBtn = event.target.closest("[data-quick-code]");
    if (quickCodeBtn) {
      state.cart.promoCode = quickCodeBtn.getAttribute("data-quick-code");
      renderCartView();
      showToast(`Applied code ${state.cart.promoCode} to Cart Quote.`);
    }
  });

  document.getElementById("btn-lines-show-all").addEventListener("click", () => {
    state.selectedLineKey = "all";
    state.searchQuery = "";
    document.getElementById("catalog-search-input").value = "";
    renderLinesView();
  });

  document.getElementById("btn-ribbon-apply").addEventListener("click", () => {
    state.cart.referralApplied = true;
    openView("cart");
    showToast(`Friend referral ${state.loyalty.referralCode} (25% off) applied in Cart.`);
  });

  document.getElementById("btn-ribbon-dismiss").addEventListener("click", () => {
    state.referralBanner.dismissed = true;
    renderLinesView();
  });

  document.getElementById("form-catalog-search").addEventListener("submit", (event) => {
    event.preventDefault();
  });
  document.getElementById("catalog-search-input").addEventListener("input", (event) => {
    state.searchQuery = event.target.value;
    renderLinesView();
  });
  document.getElementById("btn-catalog-clear").addEventListener("click", () => {
    state.selectedLineKey = "all";
    state.searchQuery = "";
    document.getElementById("catalog-search-input").value = "";
    renderLinesView();
  });

  // Feedback form handlers
  document.getElementById("fb-notes").addEventListener("input", (event) => {
    document.getElementById("fb-notes-counter").textContent = `${event.target.value.length} / 500 characters`;
  });

  document.getElementById("form-tester-feedback").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const [productKey, variantKey] = document.getElementById("fb-product-select").value.split("|");
    const checked = (name) => form.querySelector(`input[name="${name}"]:checked`)?.value ?? "";

    const result = submitTesterFeedback(state, {
      sampleCode: document.getElementById("fb-sample-code").value,
      productKey,
      variantKey,
      washMethod: checked("washMethod"),
      daysLasted: Number(document.getElementById("fb-days").value),
      washesLasted: Number(document.getElementById("fb-washes").value),
      storageMethod: checked("storageMethod"),
      comfortScore: Number(checked("comfortScore")),
      latherScore: Number(checked("latherScore")),
      scentScore: Number(checked("scentScore")),
      overallScore: Number(checked("overallScore")),
      wouldBuy: checked("wouldBuy"),
      notes: document.getElementById("fb-notes").value,
      email: document.getElementById("fb-email").value,
      publicQuoteConsent: document.getElementById("fb-public-consent").checked,
    });

    const errBox = document.getElementById("feedback-error");
    if (!result.ok) {
      errBox.hidden = false;
      errBox.textContent = result.error;
      return;
    }
    errBox.hidden = true;
    renderAll();
    showToast(`Submitted tester feedback! +${result.pointsAwarded} Hive Points added (balance: ${result.balanceAfter} pts).`);
  });

  document.getElementById("btn-receipt-apply-promo").addEventListener("click", () => {
    state.cart.promoCode = FIRST_ORDER_CODE;
    openView("cart");
    showToast("Applied FIRST25 in Cart Quote.");
  });

  document.getElementById("btn-copy-receipt-link").addEventListener("click", () => {
    copyText(`https://thetruehive.com/r/${state.loyalty.referralCode}`, "referral link");
  });

  // Rewards handlers
  document.getElementById("btn-claim-free-bar").addEventListener("click", () => {
    const result = claimFreeBarVoucher(state);
    if (!result.ok) {
      showToast(result.error);
      return;
    }
    renderAll();
    showToast(`Claimed ${result.voucher.code}! Balance is now ${result.balanceAfter} Hive Points.`);
  });

  document.getElementById("btn-copy-rewards-link").addEventListener("click", () => {
    copyText(`https://thetruehive.com/r/${state.loyalty.referralCode}`, "ambassador link");
  });

  document.getElementById("btn-simulate-referral").addEventListener("click", () => {
    state.referralBanner.active = true;
    state.referralBanner.dismissed = false;
    state.cart.referralApplied = true;
    openView("lines");
    showToast(`Simulated friend landing via /r/${state.loyalty.referralCode} — welcome ribbon active.`);
  });

  // Cart handlers
  document.getElementById("btn-nudge-add-bar").addEventListener("click", () => {
    const firstKey = state.cart.items[0]?.variantKey ?? "the-true-soap-vanilla-4oz-bar";
    addCartBar(state, firstKey, 1);
    renderNavBadge();
    renderCartView();
    showToast("Added 1 more 4 oz bar — 3-for-$25 bundle unlocked!");
  });

  document.getElementById("btn-cart-quick-add").addEventListener("click", () => {
    const variantKey = document.getElementById("cart-quick-add").value;
    state.cart.standaloneFreeBarMode = false;
    addCartBar(state, variantKey, 1);
    renderNavBadge();
    renderCartView();
  });

  document.getElementById("form-cart-promo").addEventListener("submit", (event) => {
    event.preventDefault();
    state.cart.promoCode = document.getElementById("cart-promo-input").value.trim().toUpperCase();
    renderCartView();
  });

  document.getElementById("btn-clear-promo").addEventListener("click", () => {
    state.cart.promoCode = "";
    state.cart.referralApplied = false;
    state.cart.freeBarVoucherCode = "";
    state.cart.standaloneFreeBarMode = false;
    renderCartView();
  });

  document.getElementById("cart-referral-cookie").addEventListener("change", (event) => {
    state.cart.referralApplied = event.target.checked;
    renderCartView();
  });

  document.getElementById("btn-standalone-free-bar").addEventListener("click", () => {
    toggleStandaloneFreeBar(state, !state.cart.standaloneFreeBarMode);
    renderNavBadge();
    renderCartView();
    showToast(
      state.cart.standaloneFreeBarMode
        ? "Switched to standalone $0.00 Free Bar local pickup mode."
        : "Exited standalone $0.00 Free Bar pickup mode.",
    );
  });

  document.getElementById("btn-cart-checkout").addEventListener("click", () => {
    const quote = quoteCart(state);
    if (quote.isStandaloneFreePickup) {
      const confirmed = confirmStandaloneFreeBarPickup(state);
      if (confirmed.ok) {
        renderAll();
        showToast(`Confirmed $0.00 Free Bar Pickup (${confirmed.receipt.orderCode})!`);
      }
      return;
    }
    showToast(
      `Prototype quote ready (${formatMoney(quote.totalMinor)}). Zero live Stripe or database writes in this studio.`,
    );
  });

  // Printable QR Cards handlers
  document.querySelectorAll('input[name="cardTemplate"]').forEach((radio) => {
    radio.addEventListener("change", (event) => {
      state.cards.template = event.target.value;
      renderCardsView();
    });
  });

  document.getElementById("card-code-input").addEventListener("input", (event) => {
    const val = event.target.value.trim().toUpperCase();
    if (state.cards.template === "tester") {
      state.cards.sampleCode = val || "SMP-4K9R";
    } else if (state.cards.template === "ambassador") {
      state.cards.referralCode = val || "HIVE-7K4M";
    }
    renderCardsView();
  });

  document.getElementById("card-side-select").addEventListener("change", (event) => {
    state.cards.side = event.target.value;
    renderCardsView();
  });

  document.getElementById("btn-print-cards").addEventListener("click", () => {
    window.print();
  });
}

function init() {
  buildStaticFeedbackControls();
  buildCartQuickAddSelect();
  bindEvents();

  const params = new URLSearchParams(window.location.search);
  const requestedView = params.get("view") || "lines";
  const sampleParam = params.get("s");
  if (sampleParam) {
    const code = sampleParam.trim().toUpperCase();
    document.getElementById("fb-sample-code").value = code;
    const sample = state.samples.find((item) => item.sampleCode === code);
    if (sample) {
      document.getElementById("fb-product-select").value = `${sample.productKey}|${sample.variantKey}`;
    }
  }

  openView(requestedView, { syncUrl: false });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
