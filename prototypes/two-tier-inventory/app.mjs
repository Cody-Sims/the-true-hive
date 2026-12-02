import {
  MG_PER_GRAM,
  MG_PER_OUNCE,
  adjustSupplyBalance,
  buildAiEntryDraft,
  calculateCapacity,
  createPrototypeState,
  formatDualMass,
  previewBatch,
  recordBatch,
  recordStandSale,
  releaseCuringBatch,
  sellableUnits,
  suggestPublicIngredientNames,
  supplyByKey,
  toMilligrams,
} from "./model.mjs";

let state = createPrototypeState();
let mountedSheetKind = null;

const STUBS = {
  pickups: {
    title: "Pickup appointments",
    heading: "Pickup Appointment Desk (/inventory/pickups)",
    body: "Preserved unchanged from origin/main. Customer pickup scheduling, slot capacity, and help requests keep working independently of raw supply tracking.",
  },
  locations: {
    title: "Locations",
    heading: "Storage & Meetup Locations (/inventory/locations)",
    body: "Preserved unchanged from origin/main. Storage locations configured here (such as Madisonville Studio) automatically populate Batches and Stand Sales.",
  },
  store: {
    title: "Store settings",
    heading: "Storefront Controls (/inventory/store)",
    body: "Preserved unchanged from origin/main. Checkout purchase gates and public pickup messaging stay separate from private recipes and raw supplies.",
  },
  team: {
    title: "Team board",
    heading: "Shared Team Sprint Board (/team-sprint)",
    body: "Preserved unchanged from origin/main and directly reachable from InventoryNavbar.",
  },
};

const mobileQuery = window.matchMedia("(max-width: 980px)");

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function toast(message) {
  document.getElementById("global-toast-text").textContent = message;
  document.getElementById("global-toast").hidden = false;
}

function navOwnerFor(view) {
  if (view === "products" || view === "product-edit") return "products";
  if (view === "supplies" || view === "batches" || view === "assistant") return "supplies";
  if (view === "orders" || view === "sales") return "orders";
  if (view === "history" || view === "history-supplies") return "history";
  return view;
}

/* Move inspector DOM node into native <dialog> on mobile/tablet so forms & state stay unified */
function restoreSheetContent() {
  const dialog = document.getElementById("mobile-inspector-dialog");
  const body = document.getElementById("mobile-sheet-body");
  if (mountedSheetKind === "product") {
    const content = document.getElementById("product-inspector-content");
    if (content) document.getElementById("product-inspector-host").appendChild(content);
  } else if (mountedSheetKind === "supply") {
    const content = document.getElementById("supply-inspector-content");
    if (content) document.getElementById("supply-inspector-host").appendChild(content);
  }
  mountedSheetKind = null;
  body.innerHTML = "";
  if (dialog.open) dialog.close();
}

function openMobileSheet(kind, title) {
  if (!mobileQuery.matches) return;
  restoreSheetContent();
  const dialog = document.getElementById("mobile-inspector-dialog");
  const body = document.getElementById("mobile-sheet-body");
  const content = document.getElementById(
    kind === "product" ? "product-inspector-content" : "supply-inspector-content",
  );
  if (!content) return;
  document.getElementById("mobile-sheet-title").textContent = title;
  body.appendChild(content);
  mountedSheetKind = kind;
  dialog.showModal();
}

function openView(view) {
  restoreSheetContent();
  if (view === "history-supplies") {
    state.view = "history";
    state.histTab = "supplies";
  } else {
    state.view = view;
  }

  const isStub = Object.hasOwn(STUBS, state.view);
  document.querySelectorAll("[data-view]").forEach((section) => {
    section.hidden = isStub
      ? section.getAttribute("data-view") !== "existing-stub"
      : section.getAttribute("data-view") !== state.view;
  });

  if (isStub) {
    document.getElementById("stub-title").textContent = STUBS[state.view].title;
    document.getElementById("stub-heading").textContent = STUBS[state.view].heading;
    document.getElementById("stub-body").textContent = STUBS[state.view].body;
  }

  const activeNav = navOwnerFor(state.view);
  document.querySelectorAll("[data-nav]").forEach((button) => {
    if (button.getAttribute("data-nav") === activeNav) {
      button.setAttribute("aria-current", "page");
    } else {
      button.removeAttribute("aria-current");
    }
  });

  document.getElementById("inventory-navigation").classList.add("mobile-closed");
  document.getElementById("btn-menu-toggle").setAttribute("aria-expanded", "false");
  renderAll();
}

function renderNavBadges() {
  const low = state.supplies.some((s) => s.onHandMg <= s.reorderMg);
  document.getElementById("nav-supply-dot").hidden = !low;
  const curingCount = state.batches.filter((b) => b.curingStatus === "curing").length;
  for (const id of ["sub-curing-pill", "sub-curing-pill-2", "sub-curing-pill-3"]) {
    const el = document.getElementById(id);
    if (el) {
      el.textContent = String(curingCount);
      el.hidden = curingCount === 0;
    }
  }
}

/* =====================================================================
   VIEW 1: /inventory/products
   ===================================================================== */
function renderProducts() {
  const query = (document.getElementById("prod-search").value || "").trim().toLowerCase();
  const cap = calculateCapacity(state);
  const rows = state.variants.filter((v) => {
    if (query && !`${v.title} ${v.label} ${v.sku}`.toLowerCase().includes(query)) return false;
    if (state.prodFilter === "in") return sellableUnits(v) > 0;
    if (state.prodFilter === "curing") return v.unavailable > 0;
    if (state.prodFilter === "out") return sellableUnits(v) === 0;
    return true;
  });

  document.getElementById("soap-shelf-count").textContent =
    `${rows.length} ${rows.length === 1 ? "variant" : "variants"}`;

  const tbody = document.getElementById("products-tbody");
  tbody.innerHTML = "";
  for (const v of rows) {
    const avail = sellableUnits(v);
    const tr = document.createElement("tr");
    tr.className = `is-interactive${v.key === state.selectedVariantKey ? " is-selected" : ""}`;
    tr.innerHTML = `
      <td class="cell-main">
        <strong>${escapeHtml(v.title)}</strong> · ${escapeHtml(v.label)}
        <span class="sub-line">
          ${
            v.hasRecipe
              ? `Formula linked · <strong style="color:${cap.maxLoaves < 10 ? "#70510b" : "#255228"}">${cap.maxLoaves} loaves ready</strong>`
              : "No recipe mapped yet"
          }
        </span>
      </td>
      <td class="num cell-metric-a" data-label="On hand">
        <strong>${v.onHand}</strong>${v.unavailable ? `<span class="sub-line">${v.unavailable} curing</span>` : ""}
      </td>
      <td class="num cell-metric-b" data-label="Available">
        <strong>${avail}</strong>
      </td>
      <td class="cell-status">
        <span class="stock-badge" data-state="${avail === 0 ? "out" : avail <= 5 ? "low" : "in"}">
          ${avail === 0 ? "Out of stock" : avail <= 5 ? "Low stock" : "In stock"}
        </span>
      </td>
      <td class="cell-chevron row-chevron">
        <button
          type="button"
          class="row-action-btn"
          data-inspect-product="${v.key}"
          aria-label="Inspect ${escapeHtml(v.title)}, ${escapeHtml(v.label)}"
        >
          <span aria-hidden="true">&rsaquo;</span>
        </button>
      </td>
    `;
    const activateProduct = () => {
      state.selectedVariantKey = v.key;
      renderProducts();
      openMobileSheet("product", `${v.title} · ${v.label}`);
    };
    tr.addEventListener("click", activateProduct);
    tr.querySelector("[data-inspect-product]").addEventListener("click", (e) => {
      e.stopPropagation();
      activateProduct();
    });
    tbody.appendChild(tr);
  }

  const sel = state.variants.find((v) => v.key === state.selectedVariantKey) || state.variants[0];
  document.getElementById("insp-meta-eyebrow").textContent = `Soap · Rev ${sel.revision}`;
  document.getElementById("insp-title").textContent = sel.title;
  document.getElementById("insp-variant-sub").textContent = `${sel.label} · $8.00`;
  document.getElementById("insp-quantities").innerHTML = `
    <div><dt>On hand</dt><dd>${sel.onHand}</dd></div>
    <div><dt>Held</dt><dd>${sel.held}</dd></div>
    <div><dt>Committed</dt><dd>${sel.committed}</dd></div>
    <div><dt>Curing</dt><dd>${sel.unavailable}</dd></div>
    <div><dt>Available</dt><dd>${sellableUnits(sel)}</dd></div>
    <div><dt>Rev</dt><dd>${sel.revision}</dd></div>
  `;

  const fbox = document.getElementById("insp-formula-box");
  if (sel.hasRecipe) {
    fbox.className = `inspector-formula-box${cap.maxLoaves < 10 ? " is-low" : ""}`;
    fbox.innerHTML = `
      <strong>Formula linked (${sel.barEquivalent.toFixed(1)} bar equiv.):</strong>
      Supplies ready for <strong>${cap.maxLoaves} full loaves</strong> (${cap.maxBars} bars) —
      limited by <strong>${escapeHtml(cap.limiting.join(", "))}</strong>.
      ${sel.unavailable ? `<br /><span><strong>${sel.unavailable}</strong> bars currently held in curing.</span>` : ""}
    `;
    document.getElementById("btn-insp-log-batch").hidden = false;
  } else {
    fbox.className = "inspector-formula-box is-low";
    fbox.innerHTML =
      "<strong>No recipe yet.</strong> Add a formula under <em>Edit product &amp; recipe</em> to enable automatic oil deduction.";
    document.getElementById("btn-insp-log-batch").hidden = true;
  }
}

/* =====================================================================
   VIEW 2: /inventory/products/the-true-soap (Card-Based Recipe Editor!)
   ===================================================================== */
function renderProductEdit() {
  const u = state.unit;
  const cap = calculateCapacity(state);
  const notice = document.getElementById("rec-capacity-notice");
  notice.className = `admin-notice ${cap.maxLoaves < 10 ? "" : "ok"}`;
  notice.innerHTML = `<strong>Supply readiness:</strong> Raw supplies can currently make <strong>${cap.maxLoaves} full loaves (${cap.maxBars} bars)</strong> — limited by <strong>${escapeHtml(cap.limiting.join(" & "))}</strong>.`;
  document.getElementById("rec-rev-pill").textContent = `Rev ${state.recipe.revision}`;

  const yld = Math.max(1, Number(document.getElementById("rec-yield").value) || 10);
  state.recipe.yieldBarsPerLoaf = yld;

  const cards = document.getElementById("rec-cards");
  cards.innerHTML = "";
  state.recipe.ingredients.forEach((ing, i) => {
    const s = supplyByKey(state, ing.supplyKey);
    const labelName = s ? s.name : ing.supplyKey;
    const loaf = formatDualMass(ing.mgPerLoaf, u, 2, 1);
    const bar = formatDualMass(ing.mgPerLoaf / yld, u, 3, 2);
    const div = document.createElement("div");
    div.className = "item-card";
    div.innerHTML = `
      <div class="item-card-top">
        <strong>${escapeHtml(labelName)}</strong>
        <span class="muted">On hand: ${s ? formatDualMass(s.onHandMg, u).main : "--"}</span>
      </div>
      <div class="item-card-grid">
        <input type="number" min="0.01" step="any" value="${ing.enteredQty}" data-rq="${i}" aria-label="Per loaf amount for ${escapeHtml(labelName)}" />
        <select data-ru="${i}" aria-label="Unit for ${escapeHtml(labelName)}">
          <option value="oz" ${ing.enteredUnit === "oz" ? "selected" : ""}>oz</option>
          <option value="g" ${ing.enteredUnit === "g" ? "selected" : ""}>g</option>
        </select>
      </div>
      <div class="item-card-meta">
        <span>Per loaf: <strong>${loaf.main}</strong> (${loaf.sub})</span>
        <span>Per bar: <strong>${bar.main}</strong> (${bar.sub})</span>
      </div>
    `;
    cards.appendChild(div);
  });

  cards.querySelectorAll("[data-rq]").forEach((el) => {
    el.addEventListener("change", () => {
      const idx = Number(el.getAttribute("data-rq"));
      const val = Math.max(0.01, Number(el.value) || 0.01);
      state.recipe.ingredients[idx].enteredQty = val;
      state.recipe.ingredients[idx].mgPerLoaf = toMilligrams(val, state.recipe.ingredients[idx].enteredUnit);
      renderAll();
    });
  });
  cards.querySelectorAll("[data-ru]").forEach((el) => {
    el.addEventListener("change", () => {
      const idx = Number(el.getAttribute("data-ru"));
      const nextUnit = el.value;
      const ing = state.recipe.ingredients[idx];
      ing.enteredUnit = nextUnit;
      ing.enteredQty = Number(
        (nextUnit === "g" ? ing.mgPerLoaf / MG_PER_GRAM : ing.mgPerLoaf / MG_PER_OUNCE).toFixed(nextUnit === "g" ? 1 : 2),
      );
      renderAll();
    });
  });

  const vCards = document.getElementById("rec-var-cards");
  vCards.innerHTML = state.variants
    .filter((v) => v.productKey === "the-true-soap")
    .map(
      (v) => `
      <div class="item-card">
        <div class="item-card-top">
          <div>
            <strong>${escapeHtml(v.label)}</strong>
            <span class="sub-line"><code>${escapeHtml(v.sku)}</code></span>
          </div>
          <input type="number" style="width: 5.2rem; text-align: right" min="0.25" step="0.25" value="${v.barEquivalent}" data-ve="${v.key}" aria-label="Bar equivalent for ${escapeHtml(v.label)}" />
        </div>
      </div>
    `,
    )
    .join("");
  vCards.querySelectorAll("[data-ve]").forEach((el) => {
    el.addEventListener("change", () => {
      const v = state.variants.find((x) => x.key === el.getAttribute("data-ve"));
      if (v) v.barEquivalent = Math.max(0.25, Number(el.value) || 1);
    });
  });

  document.getElementById("wb-public-ingredients").value = `Ingredients: ${suggestPublicIngredientNames(state).join(", ")}`;

  document.getElementById("wb-balances-grid").innerHTML = state.variants
    .filter((v) => v.productKey === "the-true-soap")
    .map(
      (v) => `
      <div class="inventory-inspector">
        <p class="admin-eyebrow" style="margin: 0 0 0.5rem">${escapeHtml(v.label)} · Madisonville Studio</p>
        <dl class="admin-quantities" style="margin: 0">
          <div><dt>On hand</dt><dd>${v.onHand}</dd></div>
          <div><dt>Held</dt><dd>${v.held}</dd></div>
          <div><dt>Committed</dt><dd>${v.committed}</dd></div>
          <div><dt>Curing</dt><dd>${v.unavailable}</dd></div>
          <div><dt>Available</dt><dd>${sellableUnits(v)}</dd></div>
          <div><dt>Rev</dt><dd>${v.revision}</dd></div>
        </dl>
      </div>
    `,
    )
    .join("");
}

/* =====================================================================
   VIEW 3: /inventory/supplies
   ===================================================================== */
function renderSupplies() {
  const u = state.unit;
  document.getElementById("sup-shelf-count").textContent = `${state.supplies.length} tracked`;
  const tbody = document.getElementById("supplies-tbody");
  tbody.innerHTML = "";
  for (const s of state.supplies) {
    const on = formatDualMass(s.onHandMg, u);
    const re = formatDualMass(s.reorderMg, u);
    const st = s.onHandMg === 0 ? "out" : s.onHandMg <= s.reorderMg ? "low" : "in";
    const tr = document.createElement("tr");
    tr.className = `is-interactive${s.key === state.selectedSupplyKey ? " is-selected" : ""}`;
    tr.innerHTML = `
      <td class="cell-main">
        <strong>${escapeHtml(s.name)}</strong>
        <span class="sub-line">${escapeHtml(s.category)}</span>
      </td>
      <td class="num cell-metric-a" data-label="On hand">
        <strong>${on.main}</strong>
        <span class="sub-line">${on.sub}</span>
      </td>
      <td class="num cell-metric-b" data-label="Reorder at">
        <strong>${re.main}</strong>
        <span class="sub-line">${re.sub}</span>
      </td>
      <td class="cell-status">
        <span class="stock-badge" data-state="${st}">
          ${st === "out" ? "Out of stock" : st === "low" ? "Low stock" : "Ready"}
        </span>
      </td>
      <td class="cell-chevron row-chevron">
        <button
          type="button"
          class="row-action-btn"
          data-inspect-supply="${s.key}"
          aria-label="Restock or inspect ${escapeHtml(s.name)}"
        >
          <span aria-hidden="true">&rsaquo;</span>
        </button>
      </td>
    `;
    const activateSupply = () => {
      state.selectedSupplyKey = s.key;
      renderSupplies();
      openMobileSheet("supply", `Restock · ${s.name}`);
    };
    tr.addEventListener("click", activateSupply);
    tr.querySelector("[data-inspect-supply]").addEventListener("click", (e) => {
      e.stopPropagation();
      activateSupply();
    });
    tbody.appendChild(tr);
  }

  const sel = supplyByKey(state, state.selectedSupplyKey) || state.supplies[0];
  if (sel) {
    const cur = formatDualMass(sel.onHandMg, u);
    document.getElementById("sup-insp-meta").textContent = `Raw supply · Rev ${sel.revision}`;
    document.getElementById("sup-insp-name").textContent = sel.name;
    document.getElementById("sup-insp-key").textContent = `Reorder alert at ${formatDualMass(sel.reorderMg, u).main}`;
    document.getElementById("sup-insp-balance").innerHTML =
      `<strong>On hand:</strong> ${cur.main} <span class="muted">(${cur.sub})</span>`;
    renderSupplyAdjustPreview();
  }
}

function renderSupplyAdjustPreview() {
  const sel = supplyByKey(state, state.selectedSupplyKey);
  if (!sel) return;
  const type = document.getElementById("sa-type").value;
  const unit = document.getElementById("sa-unit").value;
  const qty = Number(document.getElementById("sa-qty").value) || 0;
  const neg = type === "correction-sub" || type === "waste";
  const delta = toMilligrams(qty, unit) * (neg ? -1 : 1);
  const after = sel.onHandMg + delta;
  const el = document.getElementById("sa-preview");
  const btn = document.getElementById("btn-sa-submit");
  if (qty <= 0) {
    el.className = "admin-notice";
    el.textContent = "Enter a positive quantity.";
    btn.disabled = true;
  } else if (after < 0) {
    el.className = "admin-notice danger";
    el.innerHTML = `<strong>Not enough on hand:</strong> Only ${formatDualMass(sel.onHandMg, state.unit).main} available.`;
    btn.disabled = true;
  } else {
    el.className = "admin-notice ok";
    el.innerHTML = `<strong>New balance:</strong> ${formatDualMass(sel.onHandMg, state.unit).main} &rarr; <strong>${formatDualMass(after, state.unit).main}</strong>`;
    btn.disabled = false;
  }
}

/* =====================================================================
   VIEW 4: /inventory/batches (Zero-Clip Deduction Ledger!)
   ===================================================================== */
function renderBatches() {
  const u = state.unit;
  const cap = calculateCapacity(state);
  document.getElementById("batch-cap-pill").textContent = `${cap.maxLoaves} loaves ready`;

  const loaves = Math.max(0.5, Number(document.getElementById("b-loaves").value) || 0.5);
  const barQty = Math.max(0, Math.round(Number(document.getElementById("b-bar").value) || 0));
  const wolfQty = Math.max(0, Math.round(Number(document.getElementById("b-wolf").value) || 0));
  const curing = document.getElementById("b-curing").checked;
  const prev = previewBatch(state, { loaves, barQty, wolfQty, curing });

  const notice = document.getElementById("b-preview-notice");
  const commitBtn = document.getElementById("btn-b-commit");
  const restockBtn = document.getElementById("btn-b-restock");

  if (prev.shortages.length) {
    notice.className = "admin-notice danger";
    notice.innerHTML = `<strong>Not enough supplies on hand:</strong> Short on ${prev.shortages.map((s) => `${escapeHtml(s.name)} (${formatDualMass(s.shortageMg, u).main})`).join(", ")}. Log a restock before recording this batch.`;
    commitBtn.disabled = true;
    restockBtn.hidden = false;
    restockBtn.dataset.shortKey = prev.shortages[0].key;
  } else {
    notice.className = `admin-notice ${curing ? "" : "ok"}`;
    notice.innerHTML = curing
      ? `<strong>Ready (curing hold):</strong> Deducts all 5 supplies and holds +${barQty} Bar / +${wolfQty} Wolf out of storefront stock until released.`
      : `<strong>Ready to record:</strong> Deducts all 5 supplies and adds +${barQty} Bar / +${wolfQty} Wolf directly to sellable stock.`;
    commitBtn.disabled = false;
    restockBtn.hidden = true;
  }

  document.getElementById("b-preview-list").innerHTML = prev.deductions
    .map((d) => {
      const b = formatDualMass(d.beforeMg, u);
      const ded = formatDualMass(d.deductedMg, u);
      const a = formatDualMass(d.afterMg, u);
      return `
        <div class="deduct-row${d.shortageMg ? " is-short" : ""}">
          <div class="deduct-name"><strong>${escapeHtml(d.name)}</strong></div>
          <div class="deduct-metric num"><span class="deduct-cell-label">Before</span>${b.main}</div>
          <div class="deduct-metric num"><span class="deduct-cell-label">Deduct</span>&minus;${ded.main}</div>
          <div class="deduct-metric num" style="${d.shortageMg ? "color: var(--tomato); font-weight: 700" : ""}">
            <span class="deduct-cell-label">After</span>${a.main}
          </div>
          <div class="deduct-status">
            ${
              d.shortageMg
                ? `<span class="pill pill-danger">Short ${formatDualMass(d.shortageMg, u).main}</span>`
                : d.lowAfter
                  ? '<span class="pill pill-warn">Low after</span>'
                  : '<span class="pill pill-ok">OK</span>'
            }
          </div>
        </div>
      `;
    })
    .join("");

  const curingList = state.batches.filter((b) => b.curingStatus === "curing");
  document.getElementById("b-curing-count").textContent = `${curingList.length} curing`;
  const box = document.getElementById("b-curing-list");
  if (!curingList.length) {
    box.innerHTML = '<p class="muted">No batches currently held in curing.</p>';
  } else {
    box.innerHTML = curingList
      .map(
        (b) => `
        <div class="movement-card" style="margin-bottom: 0.7rem">
          <div class="movement-top"><strong>${escapeHtml(b.code)}</strong><span class="pill pill-warn">${b.curingUnits} bars curing</span></div>
          <p class="muted" style="margin: 0.3rem 0 0.6rem">Ready target: ${escapeHtml(b.cureTargetDate || "Unset")} · ${b.outputs.map((o) => `${o.bars} ${escapeHtml(o.label)}`).join(" + ")}</p>
          <div class="form-2 keep-pair" style="align-items: end">
            <label class="f" style="margin-bottom: 0"><span>Damaged / lost</span><input type="number" min="0" max="${b.curingUnits}" value="1" data-disc="${b.id}" /></label>
            <button type="button" class="btn btn-sm" style="width: 100%" data-rel="${b.id}">Release Batch</button>
          </div>
        </div>
      `,
      )
      .join("");
    box.querySelectorAll("[data-rel]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-rel");
        const disc = Math.max(0, Math.round(Number(box.querySelector(`[data-disc="${id}"]`).value) || 0));
        const res = releaseCuringBatch(state, id, disc);
        if (res.ok) {
          toast(
            `Released ${res.batch.code}: +${res.batch.releasedUnits} bars are now sellable${res.batch.discardedUnits ? ` (${res.batch.discardedUnits} discarded)` : ""}.`,
          );
          renderAll();
        }
      });
    });
  }

  document.getElementById("b-history-list").innerHTML = state.batches
    .map(
      (b) => `
      <li class="movement-card">
        <div class="movement-top"><strong>${escapeHtml(b.code)}</strong><span class="pill ${b.curingStatus === "curing" ? "pill-warn" : "pill-ok"}">${escapeHtml(b.curingStatus)}</span></div>
        <p class="muted" style="margin: 0.3rem 0 0">${escapeHtml(b.productTitle)} · ${b.loaves} loaves (${b.totalBars} bars)${b.discardedUnits ? ` · ${b.discardedUnits} discarded` : ""}</p>
        <details style="margin-top: 0.45rem"><summary class="muted" style="cursor: pointer">Recipe snapshot (${b.consumptions.length} supplies)</summary>
          <ul style="margin: 0.35rem 0 0; padding-left: 1.1rem; font-size: 0.8rem">
            ${b.consumptions.map((c) => `<li>${escapeHtml(c.name)}: <strong>${formatDualMass(c.mg, u).main}</strong></li>`).join("")}
          </ul>
        </details>
      </li>
    `,
    )
    .join("");
}

/* =====================================================================
   VIEW 7: /inventory/sales (Thumb-Friendly POS Stepper Cards + OCR!)
   ===================================================================== */
function renderSales() {
  const container = document.getElementById("ss-manual-cards");
  container.innerHTML = "";
  const blockers = [];
  let total = 0;

  for (const v of state.variants) {
    const avail = sellableUnits(v);
    const qty = state.manualSaleQty[v.key] || 0;
    total += qty;
    const aft = avail - qty;
    if (aft < 0) blockers.push(`${v.label} short ${Math.abs(aft)}`);

    const row = document.createElement("div");
    row.className = `pos-row${aft < 0 ? " is-over" : ""}`;
    row.innerHTML = `
      <div class="pos-info">
        <strong>${escapeHtml(v.title)}</strong> · ${escapeHtml(v.label)}
        <span class="sub-line">${avail} sellable · ${v.held + v.committed} online · ${v.unavailable} curing</span>
      </div>
      <div class="pos-controls">
        <div class="stepper">
          <button type="button" class="stepper-btn" data-step-dec="${v.key}" aria-label="Decrease sold ${escapeHtml(v.title)} ${escapeHtml(v.label)}">&minus;</button>
          <input type="number" min="0" value="${qty}" data-msq="${v.key}" aria-label="Sold quantity for ${escapeHtml(v.title)} ${escapeHtml(v.label)}" />
          <button type="button" class="stepper-btn" data-step-inc="${v.key}" aria-label="Increase sold ${escapeHtml(v.title)} ${escapeHtml(v.label)}">+</button>
        </div>
        <div class="pos-after">
          After sale
          <strong>${aft}</strong>
        </div>
      </div>
    `;
    container.appendChild(row);
  }

  container.querySelectorAll("[data-step-dec]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = btn.getAttribute("data-step-dec");
      state.manualSaleQty[k] = Math.max(0, (state.manualSaleQty[k] || 0) - 1);
      renderSales();
      container.querySelector(`[data-step-dec="${k}"]`)?.focus();
    });
  });
  container.querySelectorAll("[data-step-inc]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const k = btn.getAttribute("data-step-inc");
      state.manualSaleQty[k] = (state.manualSaleQty[k] || 0) + 1;
      renderSales();
      container.querySelector(`[data-step-inc="${k}"]`)?.focus();
    });
  });
  container.querySelectorAll("[data-msq]").forEach((el) => {
    el.addEventListener("change", () => {
      const k = el.getAttribute("data-msq");
      state.manualSaleQty[k] = Math.max(0, Math.round(Number(el.value) || 0));
      renderSales();
      container.querySelector(`[data-msq="${k}"]`)?.focus();
    });
  });

  const notice = document.getElementById("ss-manual-notice");
  const btn = document.getElementById("btn-ss-commit");
  if (blockers.length) {
    notice.className = "admin-notice danger";
    notice.innerHTML = `<strong>Exceeds sellable stock:</strong> Online reservations and curing holds stay protected (${escapeHtml(blockers.join(", "))}).`;
    btn.disabled = true;
  } else if (total === 0) {
    notice.className = "admin-notice";
    notice.textContent = "Tap + or enter sold counts above to preview deductions.";
    btn.disabled = true;
  } else {
    notice.className = "admin-notice ok";
    notice.innerHTML = `<strong>Ready:</strong> Deduct <strong>${total} bars</strong> atomically (online reservations and curing stay untouched).`;
    btn.disabled = false;
  }

  const ocrCards = document.getElementById("ss-ocr-cards");
  ocrCards.innerHTML = state.ocrDraft
    .map(
      (r) => `
      <div class="item-card">
        <div class="item-card-top">
          <strong>${escapeHtml(r.raw)}</strong>
          <span class="pill ${r.variantKey ? "pill-ok" : "pill-warn"}">${r.variantKey ? "Matched" : "Review"}</span>
        </div>
        <div class="item-card-grid">
          <select data-ov="${r.id}" aria-label="Mapped variant for ${escapeHtml(r.raw)}">
            <option value="">Ignore / choose variant...</option>
            ${state.variants.map((v) => `<option value="${v.key}" ${r.variantKey === v.key ? "selected" : ""}>${escapeHtml(v.title)} · ${escapeHtml(v.label)} (${sellableUnits(v)} avail)</option>`).join("")}
          </select>
          <input type="number" min="0" value="${r.qty}" data-oq="${r.id}" aria-label="Sold quantity for ${escapeHtml(r.raw)}" />
        </div>
      </div>
    `,
    )
    .join("");
  ocrCards.querySelectorAll("[data-ov]").forEach((el) => {
    el.addEventListener("change", () => {
      const r = state.ocrDraft.find((x) => x.id === el.getAttribute("data-ov"));
      if (r) {
        r.variantKey = el.value;
        renderSales();
      }
    });
  });
  ocrCards.querySelectorAll("[data-oq]").forEach((el) => {
    el.addEventListener("change", () => {
      const r = state.ocrDraft.find((x) => x.id === el.getAttribute("data-oq"));
      if (r) r.qty = Math.max(0, Math.round(Number(el.value) || 0));
    });
  });

  document.getElementById("ss-history-list").innerHTML = state.standSales
    .map(
      (s) => `
      <li class="movement-card">
        <div class="movement-top"><strong>${escapeHtml(s.date)} · ${escapeHtml(s.channel)}</strong><span class="movement-delta neg">-${s.totalUnits}</span></div>
        <p class="muted" style="margin: 0.3rem 0 0"><span class="pill">${escapeHtml(s.source)}</span></p>
        <p class="movement-reason">${escapeHtml(s.lines.join(" · "))}</p>
      </li>
    `,
    )
    .join("");
}

/* =====================================================================
   VIEW 5: /inventory/assistant
   ===================================================================== */
function renderAssistant() {
  document.getElementById("ai-thread").innerHTML = state.aiMessages
    .map((m) => `<div class="chat-bubble ${m.role}">${escapeHtml(m.text)}</div>`)
    .join("");
  const pill = document.getElementById("ai-status-pill");
  const box = document.getElementById("ai-preview-box");
  if (!state.aiDraft) return;

  if (state.aiDraft.type === "new") {
    pill.textContent = "Missing 1 supply";
    pill.className = "pill pill-warn";
    box.innerHTML = `
      <div class="admin-notice"><strong>Unpublished draft only:</strong> New products stay private until you publish them.</div>
      <label class="f"><span>Draft title</span><input type="text" value="${escapeHtml(state.aiDraft.title)}" /></label>
      <div class="form-2">
        <label class="f"><span>Slug</span><input type="text" value="${escapeHtml(state.aiDraft.slug)}" /></label>
        <label class="f"><span>Suggested SKU</span><input type="text" value="${escapeHtml(state.aiDraft.sku)}" /></label>
      </div>
      <p class="muted">Per bar: Olive Oil 1.200 oz <span class="pill pill-danger">Missing</span> · Coconut Oil 0.600 oz · Beeswax 0.100 oz</p>
      <button type="button" class="btn btn-secondary" style="width: 100%" data-go-sup>Create "Olive Oil" in Supplies &rarr;</button>
    `;
    box.querySelector("[data-go-sup]").addEventListener("click", () => openView("supplies"));
    return;
  }

  const d = state.aiDraft;
  const prev = previewBatch(state, { loaves: d.loaves, barQty: d.barQty, wolfQty: d.wolfQty, curing: d.curing });
  const u = state.unit;
  pill.textContent = prev.canCommit ? "Ready to confirm" : "Supply short";
  pill.className = prev.canCommit ? "pill pill-ok" : "pill pill-danger";

  box.innerHTML = `
    <div class="admin-notice ${prev.canCommit ? (d.curing ? "" : "ok") : "danger"}">
      ${
        prev.canCommit
          ? `<strong>All 5 supplies sufficient:</strong> ${d.loaves} loaves (${d.barQty} Bar + ${d.wolfQty} Wolf).`
          : `<strong>Not enough supplies on hand:</strong> Short on ${prev.shortages.map((s) => `${escapeHtml(s.name)} (${formatDualMass(s.shortageMg, u).main})`).join(", ")}.`
      }
    </div>
    <div class="form-2 keep-pair">
      <label class="f"><span>4 oz Bar split</span><input type="number" id="ai-bar" min="0" value="${d.barQty}" /></label>
      <label class="f"><span>4 oz Wolf split</span><input type="number" id="ai-wolf" min="0" value="${d.wolfQty}" /></label>
    </div>
    <label class="check-box" style="margin-bottom: 0.75rem"><input type="checkbox" id="ai-cur" ${d.curing ? "checked" : ""} /><span>Hold in curing</span></label>
    <div class="item-card-list">
      ${prev.deductions
        .map(
          (x) => `
          <div class="item-card${x.shortageMg ? " is-short" : ""}" style="padding: 0.6rem 0.75rem">
            <div class="item-card-top">
              <strong>${escapeHtml(x.name)}</strong>
              <span style="${x.shortageMg ? "color: var(--tomato); font-weight: 700" : ""}">&minus;${formatDualMass(x.deductedMg, u).main} &rarr; ${formatDualMass(x.afterMg, u).main}</span>
            </div>
          </div>
        `,
        )
        .join("")}
    </div>
    <div class="form-2" style="gap: 0.5rem">
      <button type="button" class="btn" id="btn-ai-commit" ${prev.canCommit ? "" : "disabled"}>Confirm &amp; Save</button>
      ${!prev.canCommit ? `<button type="button" class="btn btn-danger" id="btn-ai-restock">Restock &rarr;</button>` : ""}
    </div>
  `;
  document.getElementById("ai-bar").addEventListener("change", (e) => {
    d.barQty = Math.max(0, Number(e.target.value) || 0);
    renderAssistant();
  });
  document.getElementById("ai-wolf").addEventListener("change", (e) => {
    d.wolfQty = Math.max(0, Number(e.target.value) || 0);
    renderAssistant();
  });
  document.getElementById("ai-cur").addEventListener("change", (e) => {
    d.curing = e.target.checked;
    renderAssistant();
  });
  document.getElementById("btn-ai-commit").addEventListener("click", () => {
    const res = recordBatch(state, {
      loaves: d.loaves,
      barQty: d.barQty,
      wolfQty: d.wolfQty,
      curing: d.curing,
      cureTargetDate: "2027-01-12",
      note: "via AI Entry",
    });
    if (res.ok) {
      state.aiDraft = null;
      pill.textContent = "Saved";
      box.innerHTML =
        '<div class="admin-notice ok"><strong>Saved!</strong> Supplies, Products, and History have been updated.</div>';
      toast(`Recorded ${res.batch.code} after preview confirmation.`);
      renderAll();
    }
  });
  const restockBtn = document.getElementById("btn-ai-restock");
  if (restockBtn) {
    restockBtn.addEventListener("click", () => {
      state.selectedSupplyKey = prev.shortages[0].key;
      openView("supplies");
    });
  }
}

/* =====================================================================
   VIEW 8: /inventory/history
   ===================================================================== */
function renderHistory() {
  document.querySelectorAll("[data-hist-tab]").forEach((b) => {
    if (b.getAttribute("data-hist-tab") === state.histTab) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  const list = document.getElementById("hist-list");
  if (state.histTab === "products") {
    list.innerHTML = state.productMovements
      .map(
        (m) => `
        <li class="movement-card">
          <div class="movement-top">
            <div><strong>${escapeHtml(m.variant)}</strong> <span class="pill" style="margin-left: 0.35rem">${escapeHtml(m.source)}</span></div>
            <span class="movement-delta ${m.delta < 0 ? "neg" : ""}">${m.delta > 0 ? "+" : ""}${m.delta}</span>
          </div>
          <p class="muted" style="margin: 0.35rem 0 0">On hand: ${m.before} &rarr; <strong>${m.after}</strong> · ${escapeHtml(m.time)}</p>
          <p class="movement-reason">${escapeHtml(m.reason)}</p>
        </li>
      `,
      )
      .join("");
  } else {
    list.innerHTML = state.supplyMovements
      .map((m) => {
        const d = formatDualMass(m.deltaMg, state.unit);
        const a = formatDualMass(m.afterMg, state.unit);
        return `
          <li class="movement-card">
            <div class="movement-top">
              <div><strong>${escapeHtml(m.supplyName)}</strong> <span class="pill" style="margin-left: 0.35rem">${escapeHtml(m.type.replace("_", " "))}</span></div>
              <span class="movement-delta ${m.deltaMg < 0 ? "neg" : ""}">${m.deltaMg > 0 ? "+" : ""}${d.main} (${d.sub})</span>
            </div>
            <p class="muted" style="margin: 0.35rem 0 0">After: <strong>${a.main}</strong> (${a.sub}) · ${escapeHtml(m.time)}</p>
            <p class="movement-reason">${escapeHtml(m.reason)}</p>
          </li>
        `;
      })
      .join("");
  }
}

function renderAll() {
  renderNavBadges();
  renderProducts();
  renderProductEdit();
  renderSupplies();
  renderBatches();
  renderSales();
  renderAssistant();
  renderHistory();
}

function runAiPrompt(text) {
  const result = buildAiEntryDraft(state, text);
  if (!result) return;
  state.aiMessages = [
    { role: "user", text: text.trim() },
    { role: "assistant", text: result.assistantText },
  ];
  state.aiDraft = result.draft;
  renderAssistant();
}

function wireEvents() {
  mobileQuery.addEventListener("change", () => {
    if (!mobileQuery.matches) restoreSheetContent();
  });
  document.getElementById("btn-close-sheet").addEventListener("click", restoreSheetContent);
  document.getElementById("mobile-inspector-dialog").addEventListener("cancel", (e) => {
    e.preventDefault();
    restoreSheetContent();
  });

  document.getElementById("form-prod-filters").addEventListener("submit", (e) => e.preventDefault());
  document.getElementById("btn-mobile-filters").addEventListener("click", (e) => {
    const form = document.getElementById("form-prod-filters");
    const collapsed = form.classList.toggle("filters-collapsed");
    e.currentTarget.setAttribute("aria-expanded", String(!collapsed));
  });

  document.querySelectorAll("[data-nav]").forEach((b) =>
    b.addEventListener("click", () => openView(b.getAttribute("data-nav"))),
  );
  document.querySelectorAll("[data-open-view], [data-nav-go]").forEach((el) =>
    el.addEventListener("click", (e) => {
      e.preventDefault();
      openView(el.getAttribute("data-open-view") || el.getAttribute("data-nav-go"));
    }),
  );
  document.getElementById("btn-menu-toggle").addEventListener("click", (e) => {
    const closed = document.getElementById("inventory-navigation").classList.toggle("mobile-closed");
    e.currentTarget.setAttribute("aria-expanded", String(!closed));
  });

  document.querySelectorAll("[data-unit-btn]").forEach((btn) =>
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      state.unit = btn.getAttribute("data-unit-btn");
      document
        .querySelectorAll("[data-unit-btn]")
        .forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-unit-btn") === state.unit)));
      renderAll();
    }),
  );

  document.getElementById("prod-search").addEventListener("input", renderProducts);
  document.getElementById("btn-prod-reset-filter").addEventListener("click", () => {
    document.getElementById("prod-search").value = "";
    state.prodFilter = "all";
    document.querySelectorAll("[data-prod-stock-filter]").forEach((b) => b.removeAttribute("aria-current"));
    document.querySelector('[data-prod-stock-filter="all"]').setAttribute("aria-current", "page");
    renderProducts();
  });
  document.querySelectorAll("[data-prod-stock-filter]").forEach((b) =>
    b.addEventListener("click", () => {
      state.prodFilter = b.getAttribute("data-prod-stock-filter");
      document.querySelectorAll("[data-prod-stock-filter]").forEach((x) => x.removeAttribute("aria-current"));
      b.setAttribute("aria-current", "page");
      renderProducts();
    }),
  );
  document.getElementById("btn-insp-log-batch").addEventListener("click", () => openView("batches"));
  document.getElementById("form-manual-count").addEventListener("submit", (e) => {
    e.preventDefault();
    const v = state.variants.find((x) => x.key === state.selectedVariantKey);
    const dir = document.getElementById("mc-dir").value;
    const qty = Math.max(1, Math.round(Number(document.getElementById("mc-qty").value) || 0));
    const delta = dir === "reduce" ? -qty : qty;
    if (v.onHand + delta < v.held + v.committed + v.unavailable) {
      toast("Cannot reduce below held, committed, and curing units.");
      return;
    }
    const before = v.onHand;
    v.onHand += delta;
    v.revision += 1;
    state.productMovements.unshift({
      id: `pm-${state.productMovements.length + 1}`,
      variant: `${v.title} · ${v.label}`,
      delta,
      before,
      after: v.onHand,
      source: "Manual correction",
      reason: document.getElementById("mc-reason").value.trim(),
      time: "2026-12-01 20:33",
    });
    document.getElementById("mc-reason").value = "";
    restoreSheetContent();
    toast(`Updated ${v.title} · ${v.label} (${delta > 0 ? "+" : ""}${delta}).`);
    renderAll();
  });

  document.getElementById("rec-yield").addEventListener("change", renderAll);
  document.getElementById("btn-rec-save").addEventListener("click", () => {
    state.recipe.revision += 1;
    toast(`Saved private recipe for The True Soap (Rev ${state.recipe.revision}).`);
    renderAll();
  });
  document.getElementById("btn-rec-suggest").addEventListener("click", () => {
    toast("Copied descending-weight ingredient names (no weights) into the public label field.");
  });

  for (const id of ["sa-type", "sa-unit", "sa-qty"]) {
    document.getElementById(id).addEventListener("input", renderSupplyAdjustPreview);
    document.getElementById(id).addEventListener("change", renderSupplyAdjustPreview);
  }
  document.getElementById("form-sup-adjust").addEventListener("submit", (e) => {
    e.preventDefault();
    const res = adjustSupplyBalance(state, {
      supplyKey: state.selectedSupplyKey,
      actionType: document.getElementById("sa-type").value,
      quantity: Number(document.getElementById("sa-qty").value) || 0,
      unit: document.getElementById("sa-unit").value,
      reason: document.getElementById("sa-reason").value.trim(),
    });
    if (!res.ok) {
      toast(res.error);
      return;
    }
    restoreSheetContent();
    toast(`Updated ${res.supply.name}: ${res.deltaMg > 0 ? "+" : ""}${formatDualMass(res.deltaMg, state.unit).main} logged.`);
    renderAll();
  });
  document.getElementById("btn-show-new-supply").addEventListener("click", () => {
    document.getElementById("card-new-supply").hidden = false;
  });
  document.getElementById("btn-hide-new-supply").addEventListener("click", () => {
    document.getElementById("card-new-supply").hidden = true;
  });
  document.getElementById("form-add-supply").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = document.getElementById("ns-name").value.trim();
    const key = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!key || supplyByKey(state, key)) {
      toast("Enter a unique supply name.");
      return;
    }
    const unit = document.getElementById("ns-unit").value;
    const openMg = toMilligrams(Number(document.getElementById("ns-open").value) || 0, unit);
    const reorderMg = toMilligrams(Number(document.getElementById("ns-reorder").value) || 0, unit);
    state.supplies.push({ key, name, category: document.getElementById("ns-cat").value, onHandMg: openMg, reorderMg, revision: 1 });
    if (openMg > 0) {
      state.supplyMovements.unshift({
        id: `sm-${state.supplyMovements.length + 1}`,
        supplyName: name,
        type: "initial_stock",
        deltaMg: openMg,
        afterMg: openMg,
        reason: document.getElementById("ns-note").value.trim() || "Initial stock",
        time: "2026-12-01 20:34",
      });
    }
    state.selectedSupplyKey = key;
    document.getElementById("card-new-supply").hidden = true;
    document.getElementById("ns-name").value = "";
    toast(`Added supply "${name}".`);
    renderAll();
  });

  document.getElementById("b-loaves").addEventListener("input", () => {
    const loaves = Math.max(0.5, Number(document.getElementById("b-loaves").value) || 0.5);
    const total = Math.round(loaves * state.recipe.yieldBarsPerLoaf);
    const wolf = Math.min(total, Math.round(total * 0.3));
    document.getElementById("b-bar").value = String(total - wolf);
    document.getElementById("b-wolf").value = String(wolf);
    renderBatches();
  });
  for (const id of ["b-bar", "b-wolf", "b-curing"]) {
    document.getElementById(id).addEventListener("input", renderBatches);
    document.getElementById(id).addEventListener("change", renderBatches);
  }
  document.getElementById("btn-b-commit").addEventListener("click", () => {
    const res = recordBatch(state, {
      loaves: Math.max(0.5, Number(document.getElementById("b-loaves").value) || 0.5),
      barQty: Math.max(0, Math.round(Number(document.getElementById("b-bar").value) || 0)),
      wolfQty: Math.max(0, Math.round(Number(document.getElementById("b-wolf").value) || 0)),
      curing: document.getElementById("b-curing").checked,
      cureTargetDate: document.getElementById("b-cure-date").value,
    });
    if (res.ok) {
      toast(`Recorded ${res.batch.code}: deducted 5 supplies and added +${res.batch.totalBars} bars.`);
      renderAll();
    }
  });
  document.getElementById("btn-b-restock").addEventListener("click", (e) => {
    state.selectedSupplyKey = e.currentTarget.dataset.shortKey || "coconut-oil";
    openView("supplies");
    if (mobileQuery.matches) {
      const s = supplyByKey(state, state.selectedSupplyKey);
      if (s) openMobileSheet("supply", `Restock · ${s.name}`);
    }
  });

  document.querySelectorAll("[data-sales-mode]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const m = btn.getAttribute("data-sales-mode");
      document.querySelectorAll("[data-sales-mode]").forEach((b) =>
        b.setAttribute("aria-selected", String(b === btn)),
      );
      document.querySelectorAll("[data-sales-box]").forEach((box) => {
        box.hidden = box.getAttribute("data-sales-box") !== m;
      });
    }),
  );
  document.getElementById("btn-ss-commit").addEventListener("click", () => {
    const lines = Object.entries(state.manualSaleQty).map(([variantKey, qty]) => ({ variantKey, qty }));
    const res = recordStandSale(state, {
      lines,
      channel: document.getElementById("ss-channel").value,
      date: document.getElementById("ss-date").value,
      source: "Manual",
    });
    if (!res.ok) {
      toast(res.error);
      return;
    }
    Object.keys(state.manualSaleQty).forEach((k) => {
      state.manualSaleQty[k] = 0;
    });
    toast(`Recorded Manual stand sale (-${res.sale.totalUnits} bars).`);
    renderAll();
  });

  function renderAiSale(txt) {
    const ambig = /true soap/i.test(txt) && !/bar|wolf/i.test(txt);
    const rows = ambig
      ? [{ raw: "10 True Soap", variantKey: "", qty: 10 }]
      : [
          { raw: "20 True Bars", variantKey: "the-true-soap-4oz-bar", qty: 20 },
          { raw: "5 True Wolf bars", variantKey: "the-true-soap-4oz-wolf", qty: 5 },
        ];
    const box = document.getElementById("ss-ai-draft");
    box.innerHTML = `
      <div class="admin-notice ${ambig ? "" : "ok"}">${ambig ? "<strong>Clarify variant:</strong> 'True Soap' matches Bar and Wolf." : "<strong>Draft ready:</strong> Review before deducting."}</div>
      <div class="item-card-list">
        ${rows
          .map(
            (r, i) => `
            <div class="item-card">
              <div class="item-card-top"><strong>${escapeHtml(r.raw)}</strong></div>
              <div class="item-card-grid">
                <select data-asv="${i}" aria-label="Variant for ${escapeHtml(r.raw)}">
                  <option value="">Choose variant...</option>
                  ${state.variants.map((v) => `<option value="${v.key}" ${r.variantKey === v.key ? "selected" : ""}>${escapeHtml(v.title)} · ${escapeHtml(v.label)} (${sellableUnits(v)} avail)</option>`).join("")}
                </select>
                <input type="number" min="1" value="${r.qty}" data-asq="${i}" aria-label="Quantity for ${escapeHtml(r.raw)}" />
              </div>
            </div>
          `,
          )
          .join("")}
      </div>
      <button type="button" class="btn" id="btn-as-commit" style="width: 100%">Confirm &amp; Deduct Stand Sale</button>
    `;
    document.getElementById("btn-as-commit").addEventListener("click", () => {
      const lines = rows.map((_, i) => ({
        variantKey: box.querySelector(`[data-asv="${i}"]`).value,
        qty: Math.max(0, Number(box.querySelector(`[data-asq="${i}"]`).value) || 0),
      }));
      const res = recordStandSale(state, {
        lines,
        channel: "Farm Stand",
        date: document.getElementById("ss-date").value,
        source: "AI Text",
      });
      if (!res.ok) {
        toast(res.error);
        return;
      }
      box.innerHTML = '<div class="admin-notice ok"><strong>Saved!</strong> Updated Products and Stock History.</div>';
      toast(`Recorded AI Text stand sale (-${res.sale.totalUnits} bars).`);
      renderAll();
    });
  }

  document.getElementById("btn-ss-parse").addEventListener("click", () => renderAiSale(document.getElementById("ss-ai-text").value));
  document.getElementById("btn-ss-ambig").addEventListener("click", () => {
    document.getElementById("ss-ai-text").value = "I sold 10 True Soap today";
    renderAiSale(document.getElementById("ss-ai-text").value);
  });
  document.getElementById("ss-ocr-file").addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const img = document.createElement("img");
    img.src = URL.createObjectURL(file);
    img.alt = "Uploaded tally sheet preview";
    const container = document.getElementById("ss-ocr-img");
    container.innerHTML = "";
    container.appendChild(img);
    toast(`Loaded local preview for "${file.name}".`);
  });
  document.getElementById("btn-ss-ocr-commit").addEventListener("click", () => {
    const res = recordStandSale(state, {
      lines: state.ocrDraft,
      channel: "Farm Stand",
      date: document.getElementById("ss-date").value,
      source: "AI Photo OCR",
    });
    if (!res.ok) {
      toast(res.error);
      return;
    }
    toast(`Recorded OCR stand sale (-${res.sale.totalUnits} bars).`);
    renderAll();
  });

  document.querySelectorAll("[data-ai-sample]").forEach((b) =>
    b.addEventListener("click", () => {
      const sample = b.getAttribute("data-ai-sample");
      document.getElementById("ai-input").value = sample;
      runAiPrompt(sample);
    }),
  );
  document.getElementById("form-ai").addEventListener("submit", (e) => {
    e.preventDefault();
    runAiPrompt(document.getElementById("ai-input").value);
  });

  document.querySelectorAll("[data-hist-tab]").forEach((b) =>
    b.addEventListener("click", () => {
      state.histTab = b.getAttribute("data-hist-tab");
      renderHistory();
    }),
  );

  document.getElementById("btn-close-toast").addEventListener("click", () => {
    document.getElementById("global-toast").hidden = true;
  });
  document.getElementById("btn-reset").addEventListener("click", () => {
    state = createPrototypeState();
    document.getElementById("b-loaves").value = "10";
    document.getElementById("b-bar").value = "70";
    document.getElementById("b-wolf").value = "30";
    document.getElementById("b-curing").checked = false;
    openView("products");
    toast("Reset prototype to initial demo state.");
  });
}

wireEvents();

const initialView = new URLSearchParams(window.location.search).get("view");
const allowedViews = new Set([
  "products",
  "product-edit",
  "supplies",
  "batches",
  "assistant",
  "orders",
  "sales",
  "history",
  "history-supplies",
  "pickups",
  "locations",
  "store",
  "team",
]);
openView(initialView && allowedViews.has(initialView) ? initialView : "products");
