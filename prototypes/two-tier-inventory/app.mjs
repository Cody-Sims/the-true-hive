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

const STUBS = {
  pickups: {
    title: "Pickup appointments",
    heading: "Existing Pickup Appointment Desk (/inventory/pickups)",
    body: "Unchanged from origin/main. Customer pickup scheduling, slot capacity, and help requests continue operating independently of raw supply tracking.",
  },
  locations: {
    title: "Locations",
    heading: "Existing Inventory Storage & Meetup Locations (/inventory/locations)",
    body: "Unchanged from origin/main. Storage locations defined here (such as Madisonville Studio) are automatically selectable as destination locations in Batches and source locations in Stand Sales.",
  },
  store: {
    title: "Store settings",
    heading: "Existing Storefront Settings (/inventory/store)",
    body: "Unchanged from origin/main. Checkout purchase gates and public pickup messaging continue untouched; private recipes and raw supplies never leak to storefront settings.",
  },
  team: {
    title: "Team board",
    heading: "Existing Shared Team Sprint Board (/team-sprint)",
    body: "Unchanged from origin/main. Remains accessible directly from InventoryNavbar alongside the two-tier inventory workspaces.",
  },
};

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

function openView(view) {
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
    if (el) el.textContent = `${curingCount} curing`;
  }
}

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

  document.getElementById("soap-shelf-count").textContent = `${rows.length} ${rows.length === 1 ? "variant" : "variants"} on this page`;
  const tbody = document.getElementById("products-tbody");
  tbody.innerHTML = "";
  for (const v of rows) {
    const avail = sellableUnits(v);
    const tr = document.createElement("tr");
    tr.className = v.key === state.selectedVariantKey ? "is-selected" : "";
    tr.innerHTML = `
      <td>
        <strong>${escapeHtml(v.title)}</strong>
        <span class="sub-line">${escapeHtml(v.label)} &middot; <code>${escapeHtml(v.sku)}</code></span>
        ${
          v.hasRecipe
            ? `<span class="sub-line" style="color: ${cap.maxLoaves < 10 ? "#6b4d0c" : "#255228"}">Formula linked &middot; ${cap.maxLoaves} loaves ready</span>`
            : `<span class="sub-line">No recipe mapped yet</span>`
        }
      </td>
      <td class="num"><strong>${v.onHand}</strong>${v.unavailable ? `<span class="sub-line">${v.unavailable} curing</span>` : ""}</td>
      <td class="num"><strong>${avail}</strong></td>
      <td>
        <span class="inventory-stock-badge" data-state="${avail === 0 ? "out" : avail <= 5 ? "low" : "in"}">
          ${avail === 0 ? "Out of stock" : avail <= 5 ? "Low stock" : "In stock"}
        </span>
      </td>
    `;
    tr.addEventListener("click", () => {
      state.selectedVariantKey = v.key;
      renderProducts();
    });
    tbody.appendChild(tr);
  }

  const sel = state.variants.find((v) => v.key === state.selectedVariantKey) || state.variants[0];
  document.getElementById("insp-sku-badge").textContent = `Rev ${sel.revision}`;
  document.getElementById("insp-title").textContent = sel.title;
  document.getElementById("insp-variant-sub").textContent = `${sel.label} / ${sel.sku} · $8.00`;
  document.getElementById("insp-quantities").innerHTML = `
    <div><dt>On hand</dt><dd>${sel.onHand}</dd></div>
    <div><dt>Held</dt><dd>${sel.held}</dd></div>
    <div><dt>Committed</dt><dd>${sel.committed}</dd></div>
    <div><dt>Unavailable</dt><dd>${sel.unavailable}</dd></div>
    <div><dt>Available</dt><dd>${sellableUnits(sel)}</dd></div>
    <div><dt>Revision</dt><dd>${sel.revision}</dd></div>
  `;

  const fbox = document.getElementById("insp-formula-box");
  if (sel.hasRecipe) {
    fbox.className = `inspector-formula-box${cap.maxLoaves < 10 ? " is-low" : ""}`;
    fbox.innerHTML = `
      <strong>Private recipe linked (${sel.barEquivalent.toFixed(1)} bar equiv.):</strong>
      Supplies ready for <strong>${cap.maxLoaves} full loaves</strong> (${cap.maxBars} bars)
      — limited by <strong>${escapeHtml(cap.limiting.join(", "))}</strong>.
      ${sel.unavailable ? `<br /><span><strong>${sel.unavailable}</strong> bars currently in curing hold.</span>` : ""}
    `;
    document.getElementById("btn-insp-log-batch").hidden = false;
  } else {
    fbox.className = "inspector-formula-box is-low";
    fbox.innerHTML =
      "<strong>No recipe defined yet.</strong> Add a formula under <em>Edit product &amp; recipe</em> to enable automatic oil deduction.";
    document.getElementById("btn-insp-log-batch").hidden = true;
  }
}

function renderProductEdit() {
  const u = state.unit;
  const cap = calculateCapacity(state);
  const notice = document.getElementById("rec-capacity-notice");
  notice.className = `admin-notice ${cap.maxLoaves < 10 ? "" : "ok"}`;
  notice.innerHTML = `<strong>Live Supply Readiness:</strong> Raw supplies can currently make <strong>${cap.maxLoaves} full loaves (${cap.maxBars} bars)</strong> — limited by <strong>${escapeHtml(cap.limiting.join(" & "))}</strong>.`;
  document.getElementById("rec-rev-pill").textContent = `Revision ${state.recipe.revision}`;

  const yld = Math.max(1, Number(document.getElementById("rec-yield").value) || 10);
  state.recipe.yieldBarsPerLoaf = yld;

  const tbody = document.getElementById("rec-tbody");
  tbody.innerHTML = "";
  state.recipe.ingredients.forEach((ing, i) => {
    const s = supplyByKey(state, ing.supplyKey);
    const labelName = s ? s.name : ing.supplyKey;
    const loaf = formatDualMass(ing.mgPerLoaf, u, 2, 1);
    const bar = formatDualMass(ing.mgPerLoaf / yld, u, 3, 2);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${escapeHtml(labelName)}</strong><span class="sub-line">On hand: ${s ? formatDualMass(s.onHandMg, u).main : "--"}</span></td>
      <td class="num"><input type="number" class="inline-num" min="0.01" step="any" value="${ing.enteredQty}" data-rq="${i}" aria-label="Per loaf quantity for ${escapeHtml(labelName)}" /></td>
      <td>
        <select class="inline-sel" data-ru="${i}" aria-label="Unit for ${escapeHtml(labelName)}">
          <option value="oz" ${ing.enteredUnit === "oz" ? "selected" : ""}>oz</option>
          <option value="g" ${ing.enteredUnit === "g" ? "selected" : ""}>g</option>
        </select>
      </td>
      <td class="num"><strong>${loaf.main}</strong><span class="sub-line">${loaf.sub}</span></td>
      <td class="num"><strong>${bar.main}</strong><span class="sub-line">${bar.sub}</span></td>
    `;
    tbody.appendChild(tr);
  });

  tbody.querySelectorAll("[data-rq]").forEach((el) => {
    el.addEventListener("change", () => {
      const idx = Number(el.getAttribute("data-rq"));
      const val = Math.max(0.01, Number(el.value) || 0.01);
      state.recipe.ingredients[idx].enteredQty = val;
      state.recipe.ingredients[idx].mgPerLoaf = toMilligrams(val, state.recipe.ingredients[idx].enteredUnit);
      renderAll();
    });
  });
  tbody.querySelectorAll("[data-ru]").forEach((el) => {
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

  const vBody = document.getElementById("rec-var-tbody");
  vBody.innerHTML = "";
  state.variants
    .filter((v) => v.productKey === "the-true-soap")
    .forEach((v) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td><strong>${escapeHtml(v.label)}</strong><span class="sub-line"><code>${escapeHtml(v.sku)}</code></span></td>
        <td class="num"><input type="number" class="inline-num" min="0.25" step="0.25" value="${v.barEquivalent}" data-ve="${v.key}" aria-label="Bar equivalent for ${escapeHtml(v.label)}" /></td>
      `;
      vBody.appendChild(tr);
    });
  vBody.querySelectorAll("[data-ve]").forEach((el) => {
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
        <p class="inspector-kicker"><span>${escapeHtml(v.label)} · Madisonville Studio</span></p>
        <dl class="admin-quantities" style="margin: 0">
          <div><dt>On hand</dt><dd>${v.onHand}</dd></div>
          <div><dt>Held</dt><dd>${v.held}</dd></div>
          <div><dt>Committed</dt><dd>${v.committed}</dd></div>
          <div><dt>Unavailable</dt><dd>${v.unavailable}</dd></div>
          <div><dt>Available</dt><dd>${sellableUnits(v)}</dd></div>
          <div><dt>Rev</dt><dd>${v.revision}</dd></div>
        </dl>
      </div>
    `,
    )
    .join("");
}

function renderSupplies() {
  const u = state.unit;
  document.getElementById("sup-shelf-count").textContent = `${state.supplies.length} tracked materials`;
  const tbody = document.getElementById("supplies-tbody");
  tbody.innerHTML = "";
  for (const s of state.supplies) {
    const on = formatDualMass(s.onHandMg, u);
    const re = formatDualMass(s.reorderMg, u);
    const st = s.onHandMg === 0 ? "out" : s.onHandMg <= s.reorderMg ? "low" : "in";
    const tr = document.createElement("tr");
    tr.className = s.key === state.selectedSupplyKey ? "is-selected" : "";
    tr.innerHTML = `
      <td><strong>${escapeHtml(s.name)}</strong><span class="sub-line"><code>${escapeHtml(s.key)}</code> &middot; ${escapeHtml(s.category)}</span></td>
      <td class="num"><strong>${on.main}</strong><span class="sub-line">${on.sub}</span></td>
      <td class="num">${re.main}<span class="sub-line">${re.sub}</span></td>
      <td><span class="inventory-stock-badge" data-state="${st}">${st === "out" ? "Out of stock" : st === "low" ? "Low stock" : "Ready"}</span></td>
    `;
    tr.addEventListener("click", () => {
      state.selectedSupplyKey = s.key;
      renderSupplies();
    });
    tbody.appendChild(tr);
  }

  const sel = supplyByKey(state, state.selectedSupplyKey) || state.supplies[0];
  if (sel) {
    const cur = formatDualMass(sel.onHandMg, u);
    document.getElementById("sup-insp-rev").textContent = `Rev ${sel.revision}`;
    document.getElementById("sup-insp-name").textContent = sel.name;
    document.getElementById("sup-insp-key").textContent = `${sel.key} · reorder threshold ${formatDualMass(sel.reorderMg, u).main}`;
    document.getElementById("sup-insp-balance").innerHTML = `<strong>On hand:</strong> ${cur.main} <span class="muted">(${cur.sub})</span>`;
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
    el.innerHTML = `<strong>409 INSUFFICIENT_SUPPLY:</strong> Cannot subtract more than ${formatDualMass(sel.onHandMg, state.unit).main}.`;
    btn.disabled = true;
  } else {
    el.className = "admin-notice ok";
    el.innerHTML = `<strong>Preview:</strong> ${formatDualMass(sel.onHandMg, state.unit).main} &rarr; <strong>${formatDualMass(after, state.unit).main}</strong>`;
    btn.disabled = false;
  }
}

function renderBatches() {
  const u = state.unit;
  const cap = calculateCapacity(state);
  document.getElementById("batch-cap-pill").textContent = `Max ${cap.maxLoaves} loaves ready`;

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
    notice.innerHTML = `<strong>409 INSUFFICIENT_SUPPLY (Strict Zero-Floor):</strong> Short on ${prev.shortages.map((s) => `${escapeHtml(s.name)} (${formatDualMass(s.shortageMg, u).main})`).join(", ")}. Log a restock first.`;
    commitBtn.disabled = true;
    restockBtn.hidden = false;
    restockBtn.dataset.shortKey = prev.shortages[0].key;
  } else {
    notice.className = `admin-notice ${curing ? "" : "ok"}`;
    notice.innerHTML = curing
      ? `<strong>Ready (Curing Hold):</strong> Deducts all 5 supplies and adds +${barQty} Bar / +${wolfQty} Wolf to <code>on_hand</code> + <code>unavailable</code>.`
      : `<strong>Ready (Direct Sellable):</strong> Deducts all 5 supplies and adds +${barQty} Bar / +${wolfQty} Wolf straight to sellable stock.`;
    commitBtn.disabled = false;
    restockBtn.hidden = true;
  }

  document.getElementById("b-preview-tbody").innerHTML = prev.deductions
    .map((d) => {
      const b = formatDualMass(d.beforeMg, u);
      const ded = formatDualMass(d.deductedMg, u);
      const a = formatDualMass(d.afterMg, u);
      return `<tr>
        <td><strong>${escapeHtml(d.name)}</strong></td>
        <td class="num">${b.main}<span class="sub-line">${b.sub}</span></td>
        <td class="num">-${ded.main}</td>
        <td class="num" style="${d.shortageMg ? "color: var(--tomato); font-weight: 700" : ""}">${a.main}</td>
        <td>${d.shortageMg ? `<span class="pill pill-danger">Short ${formatDualMass(d.shortageMg, u).main}</span>` : d.lowAfter ? '<span class="pill pill-warn">Low after</span>' : '<span class="pill pill-ok">OK</span>'}</td>
      </tr>`;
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
          <p class="muted" style="margin: 0.3rem 0 0.55rem">Target: ${escapeHtml(b.cureTargetDate || "Unset")} · ${b.outputs.map((o) => `${o.bars} ${escapeHtml(o.label)}`).join(" + ")}</p>
          <div class="form-2">
            <label class="f" style="margin-bottom: 0"><span>Damaged/discarded</span><input type="number" min="0" max="${b.curingUnits}" value="1" data-disc="${b.id}" /></label>
            <div style="display: flex; align-items: end"><button type="button" class="btn btn-sm" style="width: 100%" data-rel="${b.id}">Release Cured Batch</button></div>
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
            `Released ${res.batch.code}: +${res.batch.releasedUnits} bars are now sellable on /inventory/products${res.batch.discardedUnits ? ` (${res.batch.discardedUnits} discarded)` : ""}.`,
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
          <ul style="margin: 0.35rem 0 0; padding-left: 1.1rem; font-size: 0.78rem">
            ${b.consumptions.map((c) => `<li>${escapeHtml(c.name)}: <strong>${formatDualMass(c.mg, u).main}</strong></li>`).join("")}
          </ul>
        </details>
      </li>
    `,
    )
    .join("");
}

function renderSales() {
  const tbody = document.getElementById("ss-manual-tbody");
  tbody.innerHTML = "";
  const blockers = [];
  let total = 0;
  for (const v of state.variants) {
    const avail = sellableUnits(v);
    const qty = state.manualSaleQty[v.key] || 0;
    total += qty;
    const aft = avail - qty;
    if (aft < 0) blockers.push(`${v.label} short ${Math.abs(aft)}`);
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td><strong>${escapeHtml(v.title)}</strong> · ${escapeHtml(v.label)}</td>
      <td class="num"><strong>${avail}</strong></td>
      <td class="num">${v.held + v.committed} ord · ${v.unavailable} cur</td>
      <td class="num"><input type="number" class="inline-num" min="0" value="${qty}" data-msq="${v.key}" aria-label="Sold quantity for ${escapeHtml(v.title)} ${escapeHtml(v.label)}" /></td>
      <td class="num" style="${aft < 0 ? "color: var(--tomato); font-weight: 700" : ""}">${aft}</td>
    `;
    tbody.appendChild(tr);
  }
  tbody.querySelectorAll("[data-msq]").forEach((el) => {
    el.addEventListener("change", () => {
      state.manualSaleQty[el.getAttribute("data-msq")] = Math.max(0, Math.round(Number(el.value) || 0));
      renderSales();
    });
  });

  const notice = document.getElementById("ss-manual-notice");
  const btn = document.getElementById("btn-ss-commit");
  if (blockers.length) {
    notice.className = "admin-notice danger";
    notice.innerHTML = `<strong>409 INSUFFICIENT_STOCK:</strong> Protects online holds &amp; curing (${escapeHtml(blockers.join(", "))}).`;
    btn.disabled = true;
  } else if (total === 0) {
    notice.className = "admin-notice";
    notice.textContent = "Enter sold quantities above.";
    btn.disabled = true;
  } else {
    notice.className = "admin-notice ok";
    notice.innerHTML = `<strong>Ready:</strong> Atomic deduction of <strong>-${total}</strong> sellable bars.`;
    btn.disabled = false;
  }

  const oBody = document.getElementById("ss-ocr-tbody");
  oBody.innerHTML = state.ocrDraft
    .map(
      (r) => `<tr>
        <td><strong>${escapeHtml(r.raw)}</strong></td>
        <td>
          <select class="inline-sel" style="width: 100% !important" data-ov="${r.id}" aria-label="Variant for ${escapeHtml(r.raw)}">
            <option value="">-- Pick variant or ignore --</option>
            ${state.variants.map((v) => `<option value="${v.key}" ${r.variantKey === v.key ? "selected" : ""}>${escapeHtml(v.title)} · ${escapeHtml(v.label)} (${sellableUnits(v)} avail)</option>`).join("")}
          </select>
        </td>
        <td class="num"><input type="number" class="inline-num" min="0" value="${r.qty}" data-oq="${r.id}" aria-label="Quantity for ${escapeHtml(r.raw)}" /></td>
      </tr>`,
    )
    .join("");
  oBody.querySelectorAll("[data-ov]").forEach((el) => {
    el.addEventListener("change", () => {
      const r = state.ocrDraft.find((x) => x.id === el.getAttribute("data-ov"));
      if (r) r.variantKey = el.value;
    });
  });
  oBody.querySelectorAll("[data-oq]").forEach((el) => {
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
      <div class="admin-notice"><strong>Unpublished draft only:</strong> AI never auto-publishes to the public storefront.</div>
      <label class="f"><span>Title</span><input type="text" value="${escapeHtml(state.aiDraft.title)}" /></label>
      <div class="form-2">
        <label class="f"><span>Slug</span><input type="text" value="${escapeHtml(state.aiDraft.slug)}" /></label>
        <label class="f"><span>SKU</span><input type="text" value="${escapeHtml(state.aiDraft.sku)}" /></label>
      </div>
      <p class="muted">Per-bar math: Olive Oil 1.200 oz <span class="pill pill-danger">Missing</span> · Coconut Oil 0.600 oz · Beeswax 0.100 oz</p>
      <button type="button" class="btn btn-secondary" style="width: 100%" data-go-sup>Create missing "Olive Oil" in Supplies &rarr;</button>
    `;
    box.querySelector("[data-go-sup]").addEventListener("click", () => openView("supplies"));
    return;
  }

  const d = state.aiDraft;
  const prev = previewBatch(state, { loaves: d.loaves, barQty: d.barQty, wolfQty: d.wolfQty, curing: d.curing });
  const u = state.unit;
  pill.textContent = prev.canCommit ? "Ready to Confirm" : "Blocked: Shortage";
  pill.className = prev.canCommit ? "pill pill-ok" : "pill pill-danger";

  box.innerHTML = `
    <div class="admin-notice ${prev.canCommit ? (d.curing ? "" : "ok") : "danger"}">
      ${
        prev.canCommit
          ? `<strong>Passed zero-floor check:</strong> ${d.loaves} loaves (${d.barQty} Bar + ${d.wolfQty} Wolf).`
          : `<strong>409 INSUFFICIENT_SUPPLY:</strong> Short on ${prev.shortages.map((s) => `${escapeHtml(s.name)} (${formatDualMass(s.shortageMg, u).main})`).join(", ")}.`
      }
    </div>
    <div class="form-2">
      <label class="f"><span>4 oz Bar split</span><input type="number" id="ai-bar" min="0" value="${d.barQty}" /></label>
      <label class="f"><span>4 oz Wolf split</span><input type="number" id="ai-wolf" min="0" value="${d.wolfQty}" /></label>
    </div>
    <label class="check-box" style="margin-bottom: 0.75rem"><input type="checkbox" id="ai-cur" ${d.curing ? "checked" : ""} /><span>Hold in curing</span></label>
    <div class="table-wrap" tabindex="0" style="border: 1px solid var(--line); border-radius: 0.4rem; margin-bottom: 0.75rem">
      <table class="inventory-stock-table">
        <thead><tr><th scope="col">Supply</th><th scope="col" class="num">Deduct</th><th scope="col" class="num">After</th></tr></thead>
        <tbody>${prev.deductions.map((x) => `<tr><td>${escapeHtml(x.name)}</td><td class="num">-${formatDualMass(x.deductedMg, u).main}</td><td class="num" style="${x.shortageMg ? "color: var(--tomato); font-weight: 700" : ""}">${formatDualMass(x.afterMg, u).main}</td></tr>`).join("")}</tbody>
      </table>
    </div>
    <div style="display: flex; gap: 0.5rem; flex-wrap: wrap">
      <button type="button" class="btn" id="btn-ai-commit" ${prev.canCommit ? "" : "disabled"} style="flex: 1">Confirm &amp; Commit Batch</button>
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
      note: "via AI Assistant",
    });
    if (res.ok) {
      state.aiDraft = null;
      pill.textContent = "Committed";
      box.innerHTML =
        '<div class="admin-notice ok"><strong>Committed!</strong> Check Products, Supplies, or History to see live updated records.</div>';
      toast(`Recorded ${res.batch.code} via AI preview confirmation.`);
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
            <div><strong>${escapeHtml(m.variant)}</strong> <span class="pill" style="margin-left: 0.4rem">${escapeHtml(m.source)}</span></div>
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
              <div><strong>${escapeHtml(m.supplyName)}</strong> <span class="pill" style="margin-left: 0.4rem">${escapeHtml(m.type.replace("_", " "))}</span></div>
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
  document.getElementById("form-prod-filters").addEventListener("submit", (e) => e.preventDefault());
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
    btn.addEventListener("click", () => {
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
      toast("409 CONFLICT: Cannot reduce below held + committed + unavailable.");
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
    toast(`Manual count updated for ${v.title} · ${v.label} (${delta > 0 ? "+" : ""}${delta}).`);
    renderAll();
  });

  document.getElementById("rec-yield").addEventListener("change", renderAll);
  document.getElementById("btn-rec-save").addEventListener("click", () => {
    state.recipe.revision += 1;
    toast(`Saved private recipe for The True Soap (Revision ${state.recipe.revision}).`);
    renderAll();
  });
  document.getElementById("btn-rec-suggest").addEventListener("click", () => {
    toast("Copied descending-weight ingredient names (no weights) into IngredientTools above.");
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
      toast(`Recorded ${res.batch.code}: deducted 5 supplies and added +${res.batch.totalBars} bars across Products & History.`);
      renderAll();
    }
  });
  document.getElementById("btn-b-restock").addEventListener("click", (e) => {
    state.selectedSupplyKey = e.currentTarget.dataset.shortKey || "coconut-oil";
    openView("supplies");
  });

  document.querySelectorAll("[data-sales-mode]").forEach((btn) =>
    btn.addEventListener("click", () => {
      const m = btn.getAttribute("data-sales-mode");
      document.querySelectorAll("[data-sales-mode]").forEach((b) => {
        const active = b === btn;
        b.setAttribute("aria-selected", String(active));
        b.className = active ? "btn btn-sm" : "btn btn-secondary btn-sm";
      });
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
    toast(`Recorded Manual stand sale (-${res.sale.totalUnits} bars) and logged in Stock History.`);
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
      <div class="table-wrap" tabindex="0" style="border: 1px solid var(--line); border-radius: 0.45rem; margin-bottom: 0.7rem">
        <table class="inventory-stock-table">
          <thead><tr><th scope="col">Mention</th><th scope="col">Variant</th><th scope="col" class="num">Qty</th></tr></thead>
          <tbody>${rows
            .map(
              (r, i) =>
                `<tr><td>${escapeHtml(r.raw)}</td><td><select class="inline-sel" style="width:100%!important" data-asv="${i}" aria-label="Variant for ${escapeHtml(r.raw)}"><option value="">-- Pick --</option>${state.variants.map((v) => `<option value="${v.key}" ${r.variantKey === v.key ? "selected" : ""}>${escapeHtml(v.title)} · ${escapeHtml(v.label)} (${sellableUnits(v)} avail)</option>`).join("")}</select></td><td class="num"><input type="number" class="inline-num" min="1" value="${r.qty}" data-asq="${i}" aria-label="Quantity for ${escapeHtml(r.raw)}" /></td></tr>`,
            )
            .join("")}</tbody>
        </table>
      </div>
      <button type="button" class="btn btn-sm" id="btn-as-commit">Confirm &amp; Deduct AI Stand Sale</button>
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
      box.innerHTML = '<div class="admin-notice ok"><strong>Committed!</strong> Updated Products &amp; Stock History.</div>';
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
    toast(`Recorded AI Photo OCR stand sale (-${res.sale.totalUnits} bars).`);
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
    toast("Reset integrated prototype to initial demo state.");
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
