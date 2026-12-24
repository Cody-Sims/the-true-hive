export type CheckoutMode = "disabled" | "stripe-test" | "stripe-live";

export interface CheckoutPresentation {
  enabled: boolean;
  mode?: CheckoutMode | undefined;
  locationKey?: string | null | undefined;
}

export function resolveCheckoutMode(
  presentation: CheckoutPresentation,
): CheckoutMode {
  return (
    presentation.mode ?? (presentation.enabled ? "stripe-test" : "disabled")
  );
}

export interface StoreSettings {
  purchasesEnabled: boolean;
  revision: number;
}

export interface StoreSettingsReceipt {
  settings: StoreSettings;
  replayed: boolean;
}

export interface StorefrontStatus {
  purchasesEnabled: boolean;
  checkoutEnabled: boolean;
  checkoutMode?: CheckoutMode;
  state: "open" | "closed" | "unconfigured" | "unavailable";
}

export function checkoutCartCopy(mode: CheckoutMode) {
  if (mode === "stripe-live") {
    return {
      heading: "Secure checkout",
      summary:
        "Card payment processed securely by Stripe. Applicable tax and receipt details are confirmed during checkout.",
      pausedNotice:
        "Checkout is unavailable. You can still resume an existing checkout.",
      submitLabel: "Proceed to checkout",
      retryLabel: "Retry checkout",
    };
  }
  return {
    heading: "Stripe test checkout",
    summary: "Test mode — no real payment. Tax is not calculated in this test.",
    pausedNotice:
      "Checkout is unavailable. You can still resume an existing test checkout.",
    submitLabel: "Continue to TEST checkout",
    retryLabel: "Retry the same TEST checkout",
  };
}

export function checkoutReturnCopy(mode: CheckoutMode) {
  if (mode !== "stripe-test") {
    return {
      title:
        mode === "stripe-live"
          ? "Back from checkout"
          : "Order status and pickup",
      description:
        mode === "stripe-live"
          ? "Check your checkout status and arrange local pickup for a paid order."
          : "Check your order status and arrange local pickup for a paid order.",
      eyebrow:
        mode === "stripe-live" ? "Secure checkout via Stripe" : "Local pickup",
      intro:
        "Check your order status, then arrange a pickup time when your order is paid. Returning here does not confirm payment.",
      loadingStatus: "Loading your current order status…",
      noscript:
        "JavaScript is required to retrieve your private order status. Your cart remains available.",
    };
  }
  return {
    title: "Back from test checkout",
    description:
      "Check your test checkout status and arrange pickup for a paid test order. No real payment.",
    eyebrow: "Stripe test checkout — no real payment",
    intro:
      "Check your test checkout status, then arrange a time when your order is paid. Returning here does not confirm payment.",
    loadingStatus: "Loading the current test checkout status…",
    noscript:
      "JavaScript is required to retrieve your private test checkout status. Your cart remains available.",
  };
}

export function checkoutCancelCopy(mode: CheckoutMode) {
  if (mode === "disabled") {
    return {
      title: "Return to your cart",
      description:
        "Review your cart or contact The True Hive about ordering and local pickup.",
      eyebrow: "Online checkout unavailable",
      intro:
        "You can review your selections and contact the shop about ordering and local pickup.",
    };
  }
  if (mode === "stripe-live") {
    return {
      title: "Return to your cart",
      description: "Review your cart and checkout status before trying again.",
      eyebrow: "Secure checkout via Stripe",
      intro:
        "Review your selections and check your order status before trying again.",
    };
  }
  return {
    title: "Return to your cart",
    description: "Review your cart and Stripe test checkout status.",
    eyebrow: "Stripe test checkout — no real payment",
    intro:
      "Review your selections and check the status of your test checkout before trying again.",
  };
}

export function adminCheckoutCopy(mode: CheckoutMode) {
  // Order-page copy is the same in every mode; the mode only changes modeBadge.
  const orders = {
    ordersTitle: "Online orders",
    ordersIntro: "Online checkouts and their pickup status.",
    ordersEyebrow: "Order ledger",
    ordersCaption: "Online orders",
    ordersEmpty: "No orders yet. They appear here when a customer checks out.",
    ordersEmptyFiltered: "No orders match this filter.",
    ordersNotFound: "We couldn't find that order.",
    orderDetailTitle: "Order detail",
  };
  if (mode === "stripe-live") {
    return {
      storeBadge: "Live payments configured",
      storeNotice:
        "Live Stripe checkout is configured. Real card payments are accepted when new checkouts are allowed. Applicable tax and receipt details are confirmed during Stripe checkout.",
      modeBadge: { label: "Live checkout", tone: "ok" as const },
      ...orders,
    };
  }
  if (mode === "stripe-test") {
    return {
      storeBadge: "Test checkout only",
      storeNotice:
        "The configured payment flow is Stripe TEST MODE only. No real charges are accepted. Sales tax is not calculated by the current test-only integration. Live sales require separate payment and tax setup.",
      modeBadge: { label: "Test checkout", tone: "info" as const },
      ...orders,
    };
  }
  return {
    storeBadge: "Checkout disabled",
    storeNotice:
      "Checkout is disabled by the runtime configuration. This switch cannot enable payments by itself. Sales tax is not calculated while checkout is disabled. Live sales require separate payment and tax setup.",
    modeBadge: { label: "Checkout off", tone: "neutral" as const },
    ...orders,
  };
}
