import type {
  CreateAdminAmbassadorResult,
  UpdateGrowthSettingsResult,
} from "../server/growth/referrals.ts";
import { STATUS_ICON_PATHS } from "../components/admin/presentation.ts";
import { GROWTH_RULE_LIMITS } from "../components/admin/growth-presentation.ts";
import { formatPercent, formatUsd } from "../domain/money-input.ts";

export interface AmbassadorFormFields {
  email: string;
  displayFirstName?: string;
  referralCode?: string;
}

export interface GrowthSettingsFormFields {
  expectedRevision: string;
  loyaltyEnabled: boolean;
  pointsPerBar: string;
  pointsForFreeBar: string;
  signupBonusPoints?: string;
  feedbackBonusPoints: string;
  referralsEnabled: boolean;
  referredDiscountBps: string;
  minQualifyingReferralMinor: string;
  maxReferralRewardsPerMonth: string;
  freeBarMaxValueMinor: string;
}

const MAX_LOOKUP_QUERY_LENGTH = 120;

export function maskEmailForDisplay(email: string): string {
  if (typeof email !== "string") return "***";
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0 || atIndex !== normalized.lastIndexOf("@")) return "***";
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (!local || !domain) return "***";
  const first = [...local][0];
  return `${first ?? "*"}***@${domain}`;
}

function parseBoundedInt(
  raw: string,
  min: number,
  max: number,
  label: string,
  /** Friendly bounds for fields the operator edits as percent or dollars. */
  range?: string,
): number {
  const message = range
    ? `${label} must be between ${range}.`
    : `${label} must be a whole number between ${min} and ${max}.`;
  const trimmed = String(raw ?? "").trim();
  if (!/^\d+$/.test(trimmed)) throw new Error(message);
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(message);
  }
  return value;
}

export function buildAmbassadorPayload(
  fields: AmbassadorFormFields,
  operationId: string,
): Record<string, unknown> {
  const email = String(fields.email ?? "").trim();
  if (!email) {
    throw new Error("Enter an ambassador email address.");
  }
  const payload: Record<string, unknown> = {
    operationId,
    email,
  };
  const firstName = String(fields.displayFirstName ?? "").trim();
  if (firstName) {
    payload["displayFirstName"] = firstName;
  }
  const code = String(fields.referralCode ?? "")
    .trim()
    .toUpperCase();
  if (code) {
    payload["referralCode"] = code;
  }
  return payload;
}

export function buildGrowthSettingsPayload(
  fields: GrowthSettingsFormFields,
  operationId: string,
): Record<string, unknown> {
  const expectedRevision = parseBoundedInt(
    fields.expectedRevision,
    1,
    2_147_483_647,
    "Settings revision",
  );
  const L = GROWTH_RULE_LIMITS;
  return {
    operationId,
    expectedRevision,
    loyaltyEnabled: Boolean(fields.loyaltyEnabled),
    pointsPerBar: parseBoundedInt(
      fields.pointsPerBar,
      L.pointsPerBar.min,
      L.pointsPerBar.max,
      "Points per bar",
    ),
    pointsForFreeBar: parseBoundedInt(
      fields.pointsForFreeBar,
      L.pointsForFreeBar.min,
      L.pointsForFreeBar.max,
      "Points for free bar",
    ),
    ...(fields.signupBonusPoints !== undefined
      ? {
          signupBonusPoints: parseBoundedInt(
            fields.signupBonusPoints,
            L.signupBonusPoints.min,
            L.signupBonusPoints.max,
            "Signup bonus points",
          ),
        }
      : {}),
    feedbackBonusPoints: parseBoundedInt(
      fields.feedbackBonusPoints,
      L.feedbackBonusPoints.min,
      L.feedbackBonusPoints.max,
      "Feedback bonus points",
    ),
    referralsEnabled: Boolean(fields.referralsEnabled),
    referredDiscountBps: parseBoundedInt(
      fields.referredDiscountBps,
      L.referredDiscountBps.min,
      L.referredDiscountBps.max,
      "Referred friend discount",
      `${formatPercent(L.referredDiscountBps.min)} and ${formatPercent(L.referredDiscountBps.max)}`,
    ),
    minQualifyingReferralMinor: parseBoundedInt(
      fields.minQualifyingReferralMinor,
      L.minQualifyingReferralMinor.min,
      L.minQualifyingReferralMinor.max,
      "Minimum first-order spend",
      `${formatUsd(L.minQualifyingReferralMinor.min)} and ${formatUsd(L.minQualifyingReferralMinor.max)}`,
    ),
    maxReferralRewardsPerMonth: parseBoundedInt(
      fields.maxReferralRewardsPerMonth,
      L.maxReferralRewardsPerMonth.min,
      L.maxReferralRewardsPerMonth.max,
      "Monthly referral reward cap",
    ),
    freeBarMaxValueMinor: parseBoundedInt(
      fields.freeBarMaxValueMinor,
      L.freeBarMaxValueMinor.min,
      L.freeBarMaxValueMinor.max,
      "Free bar voucher limit",
      `${formatUsd(L.freeBarMaxValueMinor.min)} and ${formatUsd(L.freeBarMaxValueMinor.max)}`,
    ),
  };
}

function readCsrfToken(): string {
  return (
    document
      .querySelector<HTMLMetaElement>('meta[name="csrf-token"]')
      ?.content?.trim() ?? ""
  );
}

function showStatus(
  el: HTMLElement | null,
  message: string,
  isError = false,
): void {
  if (!el) return;
  const text = el.querySelector<HTMLElement>("[data-status-text]") ?? el;
  text.textContent = message;
  el.dataset["tone"] = isError ? "bad" : "ok";
  el.setAttribute("role", isError ? "alert" : "status");
  el.querySelector("path")?.setAttribute(
    "d",
    STATUS_ICON_PATHS[isError ? "alert" : "check"],
  );
  el.hidden = false;
  el.focus();
}

/** Swaps the server-rendered ambassador list and count for the latest ones. */
async function refreshAmbassadorList(host: HTMLElement): Promise<void> {
  const response = await fetch(window.location.pathname, {
    mode: "same-origin",
    credentials: "same-origin",
    cache: "no-store",
    headers: { Accept: "text/html" },
  });
  if (!response.ok) return;
  const fresh = new DOMParser().parseFromString(
    await response.text(),
    "text/html",
  );
  const list = host.querySelector("[data-ambassadors-list]");
  const freshList = fresh.querySelector("[data-ambassadors-list]");
  if (list && freshList) list.replaceWith(document.importNode(freshList, true));
  const count = host.querySelector("[data-ambassadors-count]");
  const freshCount = fresh.querySelector("[data-ambassadors-count]");
  if (count && freshCount)
    count.textContent = (freshCount.textContent ?? "").trim();
}

function initAmbassadorForm(host: HTMLElement): void {
  const form = host.querySelector<HTMLFormElement>(
    "form[data-ambassador-form]",
  );
  if (!form) return;

  const emailInput = form.querySelector<HTMLInputElement>(
    'input[name="email"]',
  );
  const nameInput = form.querySelector<HTMLInputElement>(
    'input[name="displayFirstName"]',
  );
  const codeInput = form.querySelector<HTMLInputElement>(
    'input[name="referralCode"]',
  );
  const submitBtn = form.querySelector<HTMLButtonElement>(
    "[data-ambassador-submit]",
  );
  const statusEl = form.querySelector<HTMLElement>("[data-ambassador-status]");
  const receiptEl = form.querySelector<HTMLElement>(
    "[data-ambassador-receipt]",
  );
  const receiptCodeEl = form.querySelector<HTMLElement>(
    "[data-ambassador-receipt-code]",
  );
  const receiptPrintEl = form.querySelector<HTMLAnchorElement>(
    "[data-ambassador-receipt-print]",
  );

  let pendingOperationId: string | null = null;
  const resetOp = () => {
    pendingOperationId = null;
  };
  emailInput?.addEventListener("input", resetOp);
  nameInput?.addEventListener("input", resetOp);
  codeInput?.addEventListener("input", resetOp);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;

    if (!pendingOperationId) {
      pendingOperationId = crypto.randomUUID();
    }

    let payload: Record<string, unknown>;
    try {
      payload = buildAmbassadorPayload(
        {
          email: emailInput?.value ?? "",
          displayFirstName: nameInput?.value ?? "",
          referralCode: codeInput?.value ?? "",
        },
        pendingOperationId,
      );
    } catch (error) {
      showStatus(
        statusEl,
        error instanceof Error ? error.message : "Invalid ambassador details.",
        true,
      );
      return;
    }

    form.setAttribute("aria-busy", "true");
    if (submitBtn) submitBtn.disabled = true;

    try {
      const response = await fetch("/api/admin/ambassadors", {
        method: "POST",
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-CSRF-Token": readCsrfToken(),
        },
        body: JSON.stringify(payload),
      });

      const body = (await response.json().catch(() => ({}))) as Partial<
        CreateAdminAmbassadorResult & {
          error?: { code?: string; message?: string };
        }
      >;

      if (!response.ok || !body.ambassador) {
        showStatus(
          statusEl,
          body.error?.message ||
            "Could not save ambassador. Review the email and referral code and try again.",
          true,
        );
        return;
      }

      pendingOperationId = null;
      if (receiptCodeEl) {
        receiptCodeEl.textContent = body.ambassador.referralCode;
      }
      if (receiptPrintEl) {
        receiptPrintEl.href = body.ambassador.cardPrintUrl;
      }
      if (receiptEl) receiptEl.hidden = false;

      form.reset();
      const actionVerb = body.created
        ? "Created"
        : body.promoted
          ? "Promoted"
          : "Updated";
      showStatus(
        statusEl,
        `${actionVerb} ambassador ${body.ambassador.referralCode} (${maskEmailForDisplay(body.ambassador.email)}).`,
      );

      await refreshAmbassadorList(host).catch(() => undefined);
    } catch {
      showStatus(
        statusEl,
        "Could not reach the studio server. Retry to reuse the same idempotent operation.",
        true,
      );
    } finally {
      form.removeAttribute("aria-busy");
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

function initGrowthSettingsForm(host: HTMLElement): void {
  const form = host.querySelector<HTMLFormElement>(
    "form[data-growth-settings-form]",
  );
  if (!form) return;

  const revisionInput = form.querySelector<HTMLInputElement>(
    'input[name="expectedRevision"]',
  );
  const revisionBadge = host.querySelector<HTMLElement>(
    "[data-settings-revision]",
  );
  const submitBtn = form.querySelector<HTMLButtonElement>(
    "[data-settings-submit]",
  );
  const statusEl = form.querySelector<HTMLElement>("[data-settings-status]");

  const loyaltyCheck = form.querySelector<HTMLInputElement>(
    'input[name="loyaltyEnabled"]',
  );
  const referralsCheck = form.querySelector<HTMLInputElement>(
    'input[name="referralsEnabled"]',
  );
  const pointsPerBar = form.querySelector<HTMLInputElement>(
    'input[name="pointsPerBar"]',
  );
  const pointsForFreeBar = form.querySelector<HTMLInputElement>(
    'input[name="pointsForFreeBar"]',
  );
  const signupBonusPoints = form.querySelector<HTMLInputElement>(
    'input[name="signupBonusPoints"]',
  );
  const feedbackBonusPoints = form.querySelector<HTMLInputElement>(
    'input[name="feedbackBonusPoints"]',
  );
  const referredDiscountBps = form.querySelector<HTMLInputElement>(
    'input[name="referredDiscountBps"]',
  );
  const minQualifyingReferralMinor = form.querySelector<HTMLInputElement>(
    'input[name="minQualifyingReferralMinor"]',
  );
  const maxReferralRewardsPerMonth = form.querySelector<HTMLInputElement>(
    'input[name="maxReferralRewardsPerMonth"]',
  );
  const freeBarMaxValueMinor = form.querySelector<HTMLInputElement>(
    'input[name="freeBarMaxValueMinor"]',
  );

  let pendingOperationId: string | null = null;
  const resetOp = () => {
    pendingOperationId = null;
  };

  for (const el of form.querySelectorAll<HTMLInputElement>("input")) {
    el.addEventListener("input", resetOp);
    el.addEventListener("change", resetOp);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;

    if (!pendingOperationId) {
      pendingOperationId = crypto.randomUUID();
    }

    let payload: Record<string, unknown>;
    try {
      payload = buildGrowthSettingsPayload(
        {
          expectedRevision: revisionInput?.value ?? "",
          loyaltyEnabled: Boolean(loyaltyCheck?.checked),
          pointsPerBar: pointsPerBar?.value ?? "",
          pointsForFreeBar: pointsForFreeBar?.value ?? "",
          ...(signupBonusPoints
            ? { signupBonusPoints: signupBonusPoints.value }
            : {}),
          feedbackBonusPoints: feedbackBonusPoints?.value ?? "",
          referralsEnabled: Boolean(referralsCheck?.checked),
          referredDiscountBps: referredDiscountBps?.value ?? "",
          minQualifyingReferralMinor: minQualifyingReferralMinor?.value ?? "",
          maxReferralRewardsPerMonth: maxReferralRewardsPerMonth?.value ?? "",
          freeBarMaxValueMinor: freeBarMaxValueMinor?.value ?? "",
        },
        pendingOperationId,
      );
    } catch (error) {
      showStatus(
        statusEl,
        error instanceof Error ? error.message : "Review growth settings.",
        true,
      );
      return;
    }

    form.setAttribute("aria-busy", "true");
    if (submitBtn) submitBtn.disabled = true;

    try {
      const response = await fetch("/api/admin/ambassadors", {
        method: "PUT",
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-CSRF-Token": readCsrfToken(),
        },
        body: JSON.stringify(payload),
      });

      const body = (await response.json().catch(() => ({}))) as Partial<
        UpdateGrowthSettingsResult & {
          error?: { code?: string; message?: string };
        }
      >;

      if (!response.ok || !body.settings) {
        showStatus(
          statusEl,
          body.error?.message ||
            "Could not update growth settings. Refresh to check the latest revision.",
          true,
        );
        return;
      }

      pendingOperationId = null;
      if (revisionInput) {
        revisionInput.value = String(body.settings.revision);
      }
      if (revisionBadge) {
        revisionBadge.textContent = `Revision ${body.settings.revision}`;
      }
      showStatus(
        statusEl,
        `Saved loyalty and referral rules (revision ${body.settings.revision}).`,
      );
    } catch {
      showStatus(
        statusEl,
        "Could not reach the studio server. Retry to reuse the same idempotent operation.",
        true,
      );
    } finally {
      form.removeAttribute("aria-busy");
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

function initCustomerLookupForm(host: HTMLElement): void {
  const form = host.querySelector<HTMLFormElement>(
    "form[data-customer-lookup-form]",
  );
  if (!form) return;

  const queryInput = form.querySelector<HTMLInputElement>('input[name="q"]');
  form.addEventListener("submit", () => {
    if (!queryInput) return;
    const trimmed = queryInput.value.trim();
    const chars = [...trimmed];
    queryInput.value =
      chars.length > MAX_LOOKUP_QUERY_LENGTH
        ? chars.slice(0, MAX_LOOKUP_QUERY_LENGTH).join("")
        : trimmed;
  });
}

if (typeof document !== "undefined") {
  const workspaceHost = document.querySelector<HTMLElement>(
    "[data-growth-workspace]",
  );
  if (workspaceHost) {
    initAmbassadorForm(workspaceHost);
    initGrowthSettingsForm(workspaceHost);
    initCustomerLookupForm(workspaceHost);
  }
}
