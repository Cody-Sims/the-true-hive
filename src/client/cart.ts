import type { Catalog } from "../domain/catalog.ts";
import type { CartQuoteResult } from "../domain/promotions.ts";
import type { CheckoutMode } from "../domain/storefront.ts";
import {
  CART_STORAGE_KEY,
  money,
  parseCart,
  pricedVariants,
  projectedStock,
  resolveCart,
  stockLabel,
  updateCart,
} from "../domain/cart.ts";
import { readStoredCart, saveStoredCart } from "./cart-storage.ts";
import { createCartCheckout } from "./cart-checkout.ts";
import { clearShopPromo, readShopPromo } from "./shop-promo.ts";
import {
  requestCartQuote,
  requestCheckout,
  requestFreeBarRedemption,
} from "./checkout-request.ts";

const storage = () => window.localStorage;
const saved = readStoredCart(storage);
let lines = saved.lines;
let persistent = saved.persistent;
let catalog: Catalog | null = null;
let quote: CartQuoteResult | null = null;
let activeCode: string | null = null;
let usingShopPromo = false;
let quoteSequence = 0;
let redeeming = false;
let pendingFreeRedeemOpId: string | null = null;
let refreshing = false;
let verifying = false;
const page = document.querySelector<HTMLElement>("[data-cart-page]");
const content = page?.querySelector<HTMLElement>("[data-cart-content]");
const list = page?.querySelector<HTMLUListElement>("[data-cart-lines]");
const empty = page?.querySelector<HTMLElement>("[data-cart-empty]");
const subtotal = page?.querySelector<HTMLElement>("[data-cart-subtotal]");
const bundleNudge = page?.querySelector<HTMLElement>(
  "[data-cart-bundle-nudge]",
);
const promoDetails =
  page?.querySelector<HTMLDetailsElement>("[data-cart-promo]");
const promoForm = page?.querySelector<HTMLFormElement>(
  "[data-cart-promo-form]",
);
const promoInput = page?.querySelector<HTMLInputElement>(
  "[data-cart-promo-input]",
);
const promoApply = page?.querySelector<HTMLButtonElement>(
  "[data-cart-promo-apply]",
);
const promoClear = page?.querySelector<HTMLButtonElement>(
  "[data-cart-promo-clear]",
);
const promoStatus = page?.querySelector<HTMLElement>(
  "[data-cart-promo-status]",
);
const discountRow = page?.querySelector<HTMLElement>(
  "[data-cart-discount-row]",
);
const discountLabel = page?.querySelector<HTMLElement>(
  "[data-cart-discount-label]",
);
const discountAmount = page?.querySelector<HTMLElement>("[data-cart-discount]");
const stackingNote = page?.querySelector<HTMLElement>(
  "[data-cart-stacking-note]",
);
const totalRow = page?.querySelector<HTMLElement>("[data-cart-total-row]");
const totalAmount = page?.querySelector<HTMLElement>("[data-cart-total]");
const clear = page?.querySelector<HTMLButtonElement>("[data-cart-clear]");
const refresh = page?.querySelector<HTMLButtonElement>("[data-cart-refresh]");
const submit = page?.querySelector<HTMLButtonElement>("[data-cart-checkout]");
const defaultSubmitLabel =
  submit?.dataset.defaultLabel ?? submit?.textContent?.trim() ?? "Checkout";
const retry = page?.querySelector<HTMLButtonElement>("[data-cart-retry]");
const checkoutStatus = page?.querySelector<HTMLElement>(
  "[data-cart-checkout-status]",
);
const status = page?.querySelector<HTMLElement>("[data-cart-status]");
const storageStatus = page?.querySelector<HTMLElement>("[data-cart-storage]");
let recoveryNotice: HTMLElement | null = null;
let showingPendingSelection = false;
let latestCartUnavailable = false;
const detectedCheckoutMode =
  page?.dataset.checkoutMode ??
  document.querySelector<HTMLElement>("[data-checkout-mode]")?.dataset
    .checkoutMode;
const checkoutMode: CheckoutMode =
  detectedCheckoutMode === "stripe-live" ||
  detectedCheckoutMode === "stripe-test"
    ? detectedCheckoutMode
    : "disabled";
const isLiveMode = checkoutMode === "stripe-live";

const checkout = createCartCheckout({
  pendingStorage: () => window.sessionStorage,
  operationId: () => crypto.randomUUID(),
  navigate: (url) => window.location.assign(url),
  mode: checkoutMode,
  onState(phase, message) {
    if (checkout.hasPendingIntent) {
      showingPendingSelection = true;
    } else if (
      showingPendingSelection &&
      (phase === "idle" || phase === "closed")
    ) {
      const current = readStoredCart(storage);
      if (current.persistent) lines = current.lines;
      persistent = current.persistent;
      latestCartUnavailable = !current.persistent;
      showingPendingSelection = false;
      if (storageStatus)
        storageStatus.textContent = persistent
          ? ""
          : "The latest saved cart could not be read. No saved selections have been overwritten; review browser storage before starting another checkout.";
    }
    if (checkoutStatus) {
      checkoutStatus.textContent = message;
      if (phase !== "pending") checkoutStatus.focus();
    }
    if (!checkoutStatus && phase !== "idle")
      showRecoveryNotice(
        message,
        phase === "closed" ? "Checkout unavailable" : undefined,
      );
    if (phase === "idle") {
      recoveryNotice?.remove();
      recoveryNotice = null;
    }
    if (retry) retry.hidden = !checkout.canRetry;
    page?.setAttribute("aria-busy", String(phase === "pending"));
    render();
  },
  async request(body) {
    return requestCheckout(body, { signal: AbortSignal.timeout(15000) });
  },
});

let quoting = false;

function locked() {
  return (
    verifying ||
    refreshing ||
    quoting ||
    redeeming ||
    latestCartUnavailable ||
    checkout.phase !== "idle"
  );
}

function cartLocked() {
  return (
    verifying ||
    refreshing ||
    redeeming ||
    latestCartUnavailable ||
    checkout.hasPendingIntent
  );
}

function isStandaloneFreeBar(
  displayedLines: { variantKey: string; quantity: number }[],
): boolean {
  return Boolean(
    quote &&
    quote.standaloneFreeBarEligible &&
    quote.appliedKind === "voucher" &&
    quote.appliedCode &&
    displayedLines.length === 1 &&
    displayedLines[0]!.quantity === 1,
  );
}

function parseQuoteResult(value: unknown): CartQuoteResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (
    typeof data["subtotalMinor"] !== "number" ||
    !Number.isSafeInteger(data["subtotalMinor"]) ||
    typeof data["discountMinor"] !== "number" ||
    !Number.isSafeInteger(data["discountMinor"]) ||
    typeof data["totalMinor"] !== "number" ||
    !Number.isSafeInteger(data["totalMinor"]) ||
    typeof data["standaloneFreeBarEligible"] !== "boolean"
  )
    return null;
  return data as unknown as CartQuoteResult;
}

async function refreshQuote(explicitSubmission = false): Promise<void> {
  if (!page) return;
  const reportCodeStatus = explicitSubmission || usingShopPromo;
  const displayedLines = checkout.pendingLines ?? lines;
  if (!displayedLines.length || !catalog || catalog.source !== "database") {
    quote = null;
    if (promoStatus && !explicitSubmission)
      promoStatus.textContent = usingShopPromo
        ? !displayedLines.length
          ? `${activeCode} saved. Add an item to check the offer.`
          : `${activeCode} saved. The offer will be checked when prices are available.`
        : "";
    render();
    return;
  }
  const resolved = resolveCart(displayedLines, catalog);
  if (resolved.subtotalMinor === null) {
    quote = null;
    render();
    return;
  }
  const sequence = ++quoteSequence;
  quoting = true;
  render();
  try {
    const response = await requestCartQuote({
      lines: displayedLines,
      code: activeCode,
    });
    if (sequence !== quoteSequence) return;
    if (!response.ok) {
      quote = null;
      if (reportCodeStatus && promoStatus) {
        const body = (await response.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        promoStatus.textContent =
          body.error?.message ?? "Code could not be verified.";
      }
      return;
    }
    const parsed = parseQuoteResult(await response.json());
    if (sequence !== quoteSequence) return;
    quote = parsed;
    if (promoStatus) {
      if (activeCode && quote) {
        if (quote.appliedCode === activeCode && quote.discountMinor > 0) {
          promoStatus.textContent = `Applied ${quote.appliedLabel ?? activeCode}.`;
        } else if (quote.stackingBlockedReason) {
          promoStatus.textContent = quote.stackingBlockedReason;
        } else if (reportCodeStatus) {
          promoStatus.textContent =
            "That code is not eligible for your current cart or has expired.";
        }
      } else if (quote?.appliedKind === "referral" && quote.appliedLabel) {
        promoStatus.textContent = `${quote.appliedLabel} applied automatically.`;
      } else if (!activeCode) {
        promoStatus.textContent = "";
      }
    }
  } catch {
    if (sequence !== quoteSequence) return;
    quote = null;
    if (reportCodeStatus && promoStatus) {
      promoStatus.textContent = "Unable to verify code right now.";
    }
  } finally {
    if (sequence === quoteSequence) {
      quoting = false;
      render();
    }
  }
}

function announce(message: string) {
  if (status) status.textContent = message;
}

function showRecoveryNotice(
  message: string,
  heading = isLiveMode
    ? "Checkout — outcome not confirmed"
    : "TEST checkout — outcome not confirmed",
) {
  if (!recoveryNotice) {
    recoveryNotice = document.createElement("aside");
    recoveryNotice.className = "notice wrap";
    recoveryNotice.setAttribute("role", "status");
    recoveryNotice.append(text("h2", heading), text("p", ""));
    const link = document.createElement("a");
    link.href = "/cart";
    link.className = "text-link";
    link.textContent = isLiveMode
      ? "Review or retry the pending checkout"
      : "Review or retry the pending test checkout";
    recoveryNotice.append(link);
    document.querySelector("#main")?.prepend(recoveryNotice);
  }
  recoveryNotice.querySelector("p")!.textContent = message;
}

let toast: HTMLElement | null = null;
let toastTimer = 0;
function showAddedState(button: HTMLButtonElement) {
  if (!toast) {
    toast = document.createElement("div");
    toast.setAttribute("role", "status");
    toast.setAttribute("data-cart-toast", "");
    toast.style.cssText =
      "position:fixed;left:50%;bottom:1rem;transform:translateX(-50%);z-index:60;background:#1d1a14;color:#fff;padding:.6rem 1rem;border-radius:.5rem;font-size:.9rem;box-shadow:0 4px 16px rgba(0,0,0,.3)";
    toast.hidden = true;
    document.body.append(toast);
  }
  const link = document.createElement("a");
  link.href = "/cart";
  link.textContent = "View cart";
  link.style.cssText = "color:#fff;text-decoration:underline;margin-left:.5rem";
  toast.replaceChildren("\u2713 Added ", link);
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    if (toast) toast.hidden = true;
  }, 4000);
  button.querySelector("[data-added-mark]")?.remove();
  const mark = document.createElement("span");
  mark.setAttribute("data-added-mark", "");
  mark.setAttribute("aria-hidden", "true");
  mark.textContent = "\u2713 ";
  button.prepend(mark);
  window.setTimeout(() => mark.remove(), 2500);
}

function updateCounts() {
  const count = lines.reduce((total, line) => total + line.quantity, 0);
  for (const badge of document.querySelectorAll<HTMLElement>(
    "[data-cart-count]",
  ))
    badge.textContent = count ? ` (${count})` : "";
}

function persist() {
  persistent = saveStoredCart(storage, lines);
  updateCounts();
  if (storageStatus)
    storageStatus.textContent = persistent
      ? ""
      : "Browser storage is unavailable. Changes last only on this page and will be lost when you navigate away.";
}

async function loadCatalog(): Promise<Catalog> {
  const response = await fetch("/api/catalog", {
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error("Catalog unavailable");
  const value = (await response.json()) as Catalog;
  if (
    !value ||
    !["database", "showcase"].includes(value.source) ||
    !Array.isArray(value.products) ||
    value.products.length > 100 ||
    value.products.some(
      (product) =>
        !product ||
        typeof product.title !== "string" ||
        typeof product.slug !== "string" ||
        !["active", "concept"].includes(product.kind) ||
        !Array.isArray(product.variants) ||
        product.variants.some(
          (variant) =>
            !variant ||
            typeof variant.key !== "string" ||
            typeof variant.label !== "string",
        ),
    )
  )
    throw new Error("Invalid catalog");
  return value;
}

function text(tag: "p" | "h2" | "span", value: string, className?: string) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
}

function focusHeading() {
  page?.querySelector<HTMLElement>("[data-cart-heading]")?.focus();
}

function render() {
  updateCounts();
  if (!page || !list || !empty || !subtotal || !clear || !refresh) return;
  const displayedLines = checkout.pendingLines ?? lines;
  const resolved = resolveCart(displayedLines, catalog);
  const busy = cartLocked();
  list.replaceChildren();
  for (const line of resolved.lines) {
    const item = document.createElement("li");
    item.className = "cart-line";
    const heading = document.createElement("h2");
    if (line.product?.photo?.id) {
      const thumb = document.createElement("img");
      thumb.className = "cart-line-thumb";
      thumb.src = `/media/products/${encodeURIComponent(line.product.photo.id)}`;
      thumb.alt = line.product.photo.alt ?? "";
      thumb.width = 64;
      thumb.height = 64;
      thumb.loading = "lazy";
      item.append(thumb);
    }
    if (line.product) {
      const link = document.createElement("a");
      link.href = `/goods/${encodeURIComponent(line.product.slug)}`;
      link.textContent = line.product.title;
      heading.append(link);
    } else heading.textContent = "Unavailable product";
    item.append(heading);
    const variantDisplay = line.variant
      ? line.variant.scent
        ? `${line.variant.scent} · ${line.variant.label}`
        : line.variant.label
      : `Saved variant: ${line.variantKey}`;
    item.append(text("p", variantDisplay));
    item.append(
      text(
        "p",
        line.unitMinor === null
          ? "Price unavailable"
          : `${money(line.unitMinor)} each · ${money(line.lineMinor!)} for this line`,
      ),
    );
    if (line.product?.kind === "active" && line.variant && !line.issue)
      item.append(text("p", stockLabel(line.variant)));
    if (line.issue) item.append(text("p", line.issue, "cart-issue"));

    const form = document.createElement("form");
    const label = document.createElement("label");
    label.textContent = "Quantity";
    const input = document.createElement("input");
    input.type = "number";
    input.min = "1";
    input.max = "100";
    input.step = "1";
    input.required = true;
    input.value = String(line.quantity);
    input.disabled = busy;
    input.setAttribute(
      "aria-label",
      `Quantity for ${line.product?.title ?? line.variantKey} ${line.variant ? (line.variant.scent ? `${line.variant.scent} ${line.variant.label}` : line.variant.label) : ""}`,
    );
    const stepButton = (delta: number, symbol: string, name: string) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "button cart-step";
      button.textContent = symbol;
      button.setAttribute("aria-label", `${name} quantity`);
      button.disabled = busy;
      button.addEventListener("click", () => {
        const next = Math.min(
          100,
          Math.max(1, (Number(input.value) || line.quantity) + delta),
        );
        input.value = String(next);
        form.requestSubmit();
      });
      return button;
    };
    const stepper = document.createElement("div");
    stepper.className = "cart-stepper";
    stepper.append(
      stepButton(-1, "\u2212", "Decrease"),
      input,
      stepButton(1, "+", "Increase"),
    );
    label.append(stepper);
    const update = document.createElement("button");
    update.type = "submit";
    update.className = "button";
    update.textContent = "Update quantity";
    update.disabled = busy;
    form.append(label, update);
    input.addEventListener("change", () => {
      if (input.value !== String(line.quantity)) form.requestSubmit();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (cartLocked() || !form.reportValidity()) return;
      try {
        lines = updateCart(lines, line.variantKey, Number(input.value));
        pendingFreeRedeemOpId = null;
        persist();
        render();
        void refreshQuote();
        announce(
          `Quantity updated to ${Number(input.value)}. No stock has been reserved.`,
        );
        focusHeading();
      } catch (error) {
        announce(
          error instanceof Error
            ? error.message
            : "Quantity could not be updated.",
        );
      }
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button";
    remove.textContent = "Remove";
    remove.setAttribute(
      "aria-label",
      `Remove ${line.product?.title ?? line.variantKey} ${line.variant ? (line.variant.scent ? `${line.variant.scent} ${line.variant.label}` : line.variant.label) : ""}`,
    );
    remove.disabled = busy;
    remove.addEventListener("click", () => {
      if (cartLocked()) return;
      lines = updateCart(lines, line.variantKey, 0);
      pendingFreeRedeemOpId = null;
      persist();
      render();
      void refreshQuote();
      announce("Item removed from your cart.");
      focusHeading();
    });
    form.append(remove);
    item.append(form);
    list.append(item);
  }
  empty.hidden = displayedLines.length > 0;
  page.dataset.cartEmptyState = String(displayedLines.length === 0);
  const verifiedSubtotal = quote?.subtotalMinor ?? resolved.subtotalMinor;
  subtotal.textContent =
    verifiedSubtotal === null
      ? "Unavailable until all prices are verified"
      : money(verifiedSubtotal);
  if (bundleNudge) {
    if (quote?.bundleNudge && displayedLines.length > 0) {
      bundleNudge.textContent = quote.bundleNudge;
      bundleNudge.hidden = false;
    } else {
      bundleNudge.textContent = "";
      bundleNudge.hidden = true;
    }
  }
  if (discountRow && discountLabel && discountAmount) {
    if (quote && quote.discountMinor > 0 && displayedLines.length > 0) {
      discountLabel.textContent = quote.appliedLabel ?? "Discount";
      discountAmount.textContent = `-${money(quote.discountMinor)}`;
      discountRow.hidden = false;
    } else {
      discountRow.hidden = true;
    }
  }
  if (stackingNote) {
    if (quote?.stackingBlockedReason && displayedLines.length > 0) {
      stackingNote.textContent = quote.stackingBlockedReason;
      stackingNote.hidden = false;
    } else {
      stackingNote.textContent = "";
      stackingNote.hidden = true;
    }
  }
  if (totalRow && totalAmount) {
    const totalMinor = quote?.totalMinor ?? verifiedSubtotal;
    if (totalMinor !== null && displayedLines.length > 0) {
      totalAmount.textContent = money(totalMinor);
      totalRow.hidden = false;
    } else {
      totalRow.hidden = true;
    }
  }
  if (promoInput) promoInput.disabled = busy;
  if (promoApply) promoApply.disabled = busy || !displayedLines.length;
  if (promoClear) {
    promoClear.hidden = !activeCode;
    promoClear.disabled = busy;
  }
  clear.disabled = busy || !lines.length;
  refresh.disabled =
    verifying || refreshing || redeeming || checkout.hasPendingIntent;
  const freeBarMode = isStandaloneFreeBar(displayedLines);
  if (submit) {
    submit.textContent = freeBarMode
      ? "Confirm Free Reward Pickup ($0.00)"
      : defaultSubmitLabel;
    submit.dataset.redeemMode = freeBarMode ? "free-bar" : "stripe";
    submit.disabled =
      locked() || !resolved.canCheckout || page.dataset.testEnabled !== "true";
  }
  if (retry) {
    retry.hidden = !checkout.canRetry;
    retry.disabled = refreshing || verifying || redeeming;
  }
  content?.setAttribute("aria-busy", String(refreshing || redeeming));
}

function displaySignature() {
  return JSON.stringify(
    resolveCart(lines, catalog).lines.map((line) => ({
      variantKey: line.variantKey,
      quantity: line.quantity,
      unitMinor: line.unitMinor,
      issue: line.issue,
      stock: line.variant ? stockLabel(line.variant) : null,
    })),
  );
}

function cartReadyMessage() {
  const resolved = resolveCart(lines, catalog);
  if (!resolved.lines.length) return "";
  const open = resolved.lines.filter((line) => line.issue).length;
  return open
    ? `Prices refreshed. ${open === 1 ? "1 item needs" : `${open} items need`} attention before checkout.`
    : "Prices and availability refreshed. Nothing needs attention.";
}

async function refreshCatalog(initialRead = false) {
  if (cartLocked() && !initialRead) return false;
  refreshing = true;
  render();
  try {
    catalog = await loadCatalog();
    announce(
      checkout.phase !== "idle"
        ? "Current catalog prices loaded. These do not confirm the existing order total, payment or stock release. Pending checkout recovery is still required."
        : saved.recovered
          ? "Invalid saved cart data was removed. Current catalog prices are loaded; review your selections. No stock has been reserved."
          : cartReadyMessage(),
    );
    return true;
  } catch {
    catalog = null;
    quote = null;
    announce(
      "The catalog is unavailable. Saved selections are kept, but prices and availability cannot be verified. Try refreshing later.",
    );
    return false;
  } finally {
    refreshing = false;
    render();
    if (catalog) void refreshQuote();
  }
}

promoForm?.addEventListener("submit", (event) => {
  event.preventDefault();
  if (cartLocked() || !promoInput) return;
  const entered = promoInput.value.trim().toUpperCase();
  if (!entered) {
    clearShopPromo();
    usingShopPromo = false;
    activeCode = null;
    pendingFreeRedeemOpId = null;
    void refreshQuote();
    return;
  }
  if (!/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(entered)) {
    if (promoStatus) {
      promoStatus.textContent =
        "Codes must be 3 to 40 letters, numbers, or hyphens.";
    }
    return;
  }
  promoInput.value = entered;
  clearShopPromo();
  usingShopPromo = false;
  activeCode = entered;
  pendingFreeRedeemOpId = null;
  void refreshQuote(true);
});

promoClear?.addEventListener("click", () => {
  if (cartLocked()) return;
  clearShopPromo();
  usingShopPromo = false;
  activeCode = null;
  pendingFreeRedeemOpId = null;
  if (promoInput) promoInput.value = "";
  if (promoStatus) promoStatus.textContent = "Code removed.";
  void refreshQuote();
});

clear?.addEventListener("click", () => {
  if (cartLocked()) return;
  lines = [];
  quote = null;
  pendingFreeRedeemOpId = null;
  persist();
  render();
  announce("Your cart has been cleared.");
  focusHeading();
});
refresh?.addEventListener("click", () => {
  if (latestCartUnavailable) {
    const current = readStoredCart(storage);
    if (!current.persistent) {
      announce(
        "The latest saved cart is still unavailable. Nothing has been overwritten.",
      );
      return;
    }
    lines = current.lines;
    persistent = true;
    latestCartUnavailable = false;
    if (storageStatus) storageStatus.textContent = "";
  }
  void refreshCatalog();
});
submit?.addEventListener("click", async () => {
  if (locked() || page?.dataset.testEnabled !== "true") return;
  const before = displaySignature();
  verifying = true;
  render();
  try {
    catalog = await loadCatalog();
  } catch {
    catalog = null;
    announce(
      "Current prices could not be verified. No new checkout was started.",
    );
    return;
  } finally {
    verifying = false;
    render();
  }
  if (before !== displaySignature()) {
    void refreshQuote();
    announce(
      isLiveMode
        ? "Prices or availability changed. Review the refreshed cart before proceeding to checkout."
        : "Prices or availability changed. Review the refreshed cart before continuing to TEST checkout.",
    );
    focusHeading();
    return;
  }
  if (!resolveCart(lines, catalog).canCheckout) return;
  if (activeCode || quote === null) {
    await refreshQuote();
  }
  if (isStandaloneFreeBar(lines) && quote?.appliedCode) {
    redeeming = true;
    render();
    if (checkoutStatus) {
      checkoutStatus.textContent =
        "Confirming your free bar local pickup order…";
    }
    try {
      pendingFreeRedeemOpId ??= crypto.randomUUID();
      const response = await requestFreeBarRedemption(
        JSON.stringify({
          operationId: pendingFreeRedeemOpId,
          variantKey: lines[0]!.variantKey,
          voucherCode: quote.appliedCode,
        }),
        { signal: AbortSignal.timeout(15000) },
      );
      const result = (await response.json().catch(() => ({}))) as {
        redirectUrl?: unknown;
        error?: { message?: string };
      };
      if (!response.ok) {
        if (response.status === 400 || response.status === 403) {
          pendingFreeRedeemOpId = null;
        }
        if (checkoutStatus) {
          checkoutStatus.textContent =
            result.error?.message ??
            "Free reward pickup could not be confirmed. Review your cart and try again.";
          checkoutStatus.focus();
        }
        return;
      }
      if (result.redirectUrl !== "/checkout/return") {
        throw new Error("Unverified redemption redirect");
      }
      pendingFreeRedeemOpId = null;
      if (checkoutStatus) {
        checkoutStatus.textContent =
          "Free reward pickup confirmed! Opening pickup scheduling…";
      }
      window.location.assign("/checkout/return");
    } catch {
      if (checkoutStatus) {
        checkoutStatus.textContent =
          "Reward redemption outcome could not be confirmed. Click Confirm Free Reward Pickup again to safely retry the same request.";
        checkoutStatus.focus();
      }
    } finally {
      redeeming = false;
      render();
    }
    return;
  }
  const discountCodes =
    quote?.appliedKind === "voucher" && quote.appliedCode
      ? { voucherCode: quote.appliedCode }
      : activeCode
        ? { promoCode: activeCode }
        : undefined;
  await checkout.start(lines, discountCodes);
});
retry?.addEventListener("click", () => {
  void checkout.retry();
});

for (const form of document.querySelectorAll<HTMLFormElement>(
  "[data-add-to-cart]",
)) {
  const scentPicker = form.querySelector<HTMLElement>("[data-scent-picker]");
  if (scentPicker) {
    scentPicker.addEventListener("click", (event) => {
      const button =
        event.target instanceof Element
          ? event.target.closest<HTMLButtonElement>("[data-scent-choice]")
          : null;
      if (
        !button ||
        button.disabled ||
        form.getAttribute("aria-busy") === "true"
      )
        return;
      const chosenScent = button.dataset["scentChoice"] ?? "";
      const currentChecked = form.querySelector<HTMLInputElement>(
        'input[type="radio"][name="variantKey"]:checked',
      );
      const preferredFormat = currentChecked?.dataset["variantFormat"] ?? "";
      for (const pill of scentPicker.querySelectorAll<HTMLButtonElement>(
        "[data-scent-choice]",
      )) {
        pill.setAttribute(
          "aria-pressed",
          String(pill.dataset["scentChoice"] === chosenScent),
        );
      }
      const matchingRadios: HTMLInputElement[] = [];
      for (const option of form.querySelectorAll<HTMLLabelElement>(
        "label[data-option-scent]",
      )) {
        const matches = (option.dataset["optionScent"] ?? "") === chosenScent;
        option.hidden = !matches;
        if (matches) {
          const input = option.querySelector<HTMLInputElement>(
            'input[type="radio"][name="variantKey"]',
          );
          if (input && !input.disabled) matchingRadios.push(input);
        }
      }
      const nextRadio =
        matchingRadios.find(
          (input) => input.dataset["variantFormat"] === preferredFormat,
        ) ?? matchingRadios[0];
      if (nextRadio) {
        nextRadio.checked = true;
        nextRadio.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity() || form.getAttribute("aria-busy") === "true")
      return;
    const feedback = form.querySelector<HTMLElement>("[data-add-status]");
    if (checkout.hasPendingIntent) {
      if (feedback)
        feedback.textContent = isLiveMode
          ? "Checkout recovery is required before changing this selection. Open your cart to recover the same intent; no item was added."
          : "TEST checkout recovery is required before changing this selection. Open your cart to recover the same intent; no item was added.";
      return;
    }
    const button = form.querySelector<HTMLButtonElement>(
      'button[type="submit"]',
    )!;
    const data = new FormData(form);
    const variantKey = String(data.get("variantKey") ?? "");
    const quantity = Number(data.get("quantity"));
    button.disabled = true;
    form.setAttribute("aria-busy", "true");
    try {
      const current = await loadCatalog();
      const product = current.products.find((product) =>
        pricedVariants(product).some((variant) => variant.key === variantKey),
      );
      const variant = product?.variants.find(
        (variant) => variant.key === variantKey,
      );
      if (!variant)
        throw new Error(
          "This variant or price is no longer available. Reload the product page.",
        );
      const stock = projectedStock(variant);
      if (stock?.state === "out_of_stock" || stock?.state === "not_offered")
        throw new Error(
          "This variant is currently unavailable. Nothing was added.",
        );
      const next = updateCart(lines, variantKey, quantity, "add");
      if (
        stock?.state === "low_stock" &&
        next.find((line) => line.variantKey === variantKey)!.quantity >
          stock.remaining!
      )
        throw new Error(
          `Only ${stock.remaining} left. Reduce the quantity in your cart.`,
        );
      lines = next;
      persist();
      if (feedback) {
        if (persistent) {
          const viewCart = document.createElement("a");
          viewCart.href = "/cart";
          viewCart.textContent = "View cart";
          feedback.replaceChildren("Added to your cart. ", viewCart);
        } else
          feedback.textContent =
            "Added for this page only. Browser storage is blocked; navigating away will lose this selection.";
      }
      if (persistent) showAddedState(button);
    } catch (error) {
      if (feedback)
        feedback.textContent =
          error instanceof Error
            ? error.message
            : "The selection could not be saved.";
    } finally {
      form.setAttribute("aria-busy", "false");
      button.disabled = false;
    }
  });
}

window.addEventListener("storage", (event) => {
  if (event.key !== CART_STORAGE_KEY && event.key !== null) return;
  if (checkout.hasPendingIntent || verifying) {
    announce(
      "The saved cart changed in another tab. This checkout intent remains unchanged. Do not start a second checkout.",
    );
    return;
  }
  lines = parseCart(event.key === null ? null : event.newValue).lines;
  render();
  announce(
    "Your cart was updated in another tab. Refresh current prices before checkout.",
  );
});
window.addEventListener("beforeunload", (event) => {
  if (
    checkout.phase === "pending" ||
    checkout.phase === "uncertain" ||
    (checkout.phase === "blocked" && checkout.hasPendingIntent)
  ) {
    event.preventDefault();
    event.returnValue = "";
  }
});

checkout.announceRecovery();
updateCounts();
const shopPromo = readShopPromo();
if (page) {
  let pendingCode: string | null = null;
  try {
    const stored = window.sessionStorage.getItem(
      "true-hive:pending-promo-code",
    );
    if (stored) {
      pendingCode = stored.trim().toUpperCase();
      // Preserve the voucher code across navigation to /goods if the cart is currently empty.
      if (lines.length > 0) {
        window.sessionStorage.removeItem("true-hive:pending-promo-code");
      }
    }
  } catch {
    pendingCode = null;
  }
  const explicitCode =
    new URLSearchParams(window.location.search)
      .get("code")
      ?.trim()
      .toUpperCase() || pendingCode;
  if (explicitCode && /^[A-Z0-9][A-Z0-9-]{2,39}$/.test(explicitCode)) {
    activeCode = explicitCode;
  } else if (shopPromo && !checkout.hasPendingIntent) {
    activeCode = shopPromo;
    usingShopPromo = true;
  }
  if (activeCode) {
    if (promoInput) promoInput.value = activeCode;
    if (promoDetails) promoDetails.open = true;
  }
  if (!checkout.hasPendingIntent) persist();
  if (saved.recovered)
    announce(
      "Some invalid saved cart data was removed. Please review your selections.",
    );
  render();
  void refreshCatalog(true);
}

window.setTimeout(() => {
  const status = document.querySelector("[data-cart-status]");
  const stalled = document.querySelector<HTMLElement>("[data-cart-stalled]");
  if (status && stalled && /^Loading/.test(status.textContent?.trim() ?? "")) {
    stalled.hidden = false;
    stalled
      .querySelector("[data-cart-reload]")
      ?.addEventListener("click", () => location.reload());
  }
}, 8000);
