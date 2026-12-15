import type {
  AdminAmbassadorRecord,
  AdminAmbassadorsWorkspace,
  CreateAdminAmbassadorResult,
  UpdateGrowthSettingsResult,
} from "../server/growth/referrals.ts";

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

export function formatBpsPercent(bps: number): string {
  if (!Number.isFinite(bps)) return "—";
  const pct = bps / 100;
  return Number.isInteger(pct) ? `${pct}%` : `${Number(pct.toFixed(2))}%`;
}

export function formatMinorUsd(minor: number): string {
  if (!Number.isFinite(minor)) return "—";
  return `$${(minor / 100).toFixed(2)}`;
}

function parseBoundedInt(
  raw: string,
  min: number,
  max: number,
  label: string,
): number {
  const trimmed = String(raw ?? "").trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(
      `${label} must be a whole number between ${min} and ${max}.`,
    );
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(
      `${label} must be a whole number between ${min} and ${max}.`,
    );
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
  return {
    operationId,
    expectedRevision,
    loyaltyEnabled: Boolean(fields.loyaltyEnabled),
    pointsPerBar: parseBoundedInt(
      fields.pointsPerBar,
      1,
      10_000,
      "Points per bar",
    ),
    pointsForFreeBar: parseBoundedInt(
      fields.pointsForFreeBar,
      1,
      100_000,
      "Points for free bar",
    ),
    ...(fields.signupBonusPoints !== undefined
      ? {
          signupBonusPoints: parseBoundedInt(
            fields.signupBonusPoints,
            0,
            10_000,
            "Signup bonus points",
          ),
        }
      : {}),
    feedbackBonusPoints: parseBoundedInt(
      fields.feedbackBonusPoints,
      0,
      10_000,
      "Feedback bonus points",
    ),
    referralsEnabled: Boolean(fields.referralsEnabled),
    referredDiscountBps: parseBoundedInt(
      fields.referredDiscountBps,
      100,
      5_000,
      "Referred discount basis points",
    ),
    minQualifyingReferralMinor: parseBoundedInt(
      fields.minQualifyingReferralMinor,
      0,
      99_999_999,
      "Minimum qualifying referral spend (cents)",
    ),
    maxReferralRewardsPerMonth: parseBoundedInt(
      fields.maxReferralRewardsPerMonth,
      1,
      1_000,
      "Monthly referral reward cap",
    ),
    freeBarMaxValueMinor: parseBoundedInt(
      fields.freeBarMaxValueMinor,
      100,
      10_000,
      "Free bar max value (cents)",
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
  el.textContent = message;
  el.dataset.state = isError ? "error" : "ok";
  el.hidden = false;
  el.focus();
}

function makeCell(text: string, className?: string): HTMLTableCellElement {
  const td = document.createElement("td");
  if (className) td.className = className;
  td.textContent = text;
  return td;
}

function renderAmbassadorsTable(
  tbody: HTMLTableSectionElement | null,
  countEl: HTMLElement | null,
  ambassadors: AdminAmbassadorRecord[],
  total: number,
): void {
  if (countEl) {
    countEl.textContent = `${total} active`;
  }
  if (!tbody) return;
  tbody.replaceChildren();
  if (!ambassadors.length) {
    const tr = document.createElement("tr");
    const td = makeCell(
      "No active ambassadors yet. Promote a trusted friend or family member above.",
      "growth-muted",
    );
    td.colSpan = 5;
    tr.appendChild(td);
    tbody.appendChild(tr);
    return;
  }

  const sorted = [...ambassadors].sort((a, b) => {
    if (b.issuedFreeBars !== a.issuedFreeBars) {
      return b.issuedFreeBars - a.issuedFreeBars;
    }
    if (b.referralCount !== a.referralCount) {
      return b.referralCount - a.referralCount;
    }
    return a.createdAt < b.createdAt ? 1 : -1;
  });

  for (const amb of sorted) {
    const tr = document.createElement("tr");

    const tdName = document.createElement("td");
    const masked = maskEmailForDisplay(amb.email);
    const strong = document.createElement("strong");
    strong.textContent = amb.displayFirstName?.trim() || masked;
    tdName.appendChild(strong);
    if (amb.displayFirstName?.trim()) {
      const sub = document.createElement("div");
      sub.className = "growth-muted";
      sub.textContent = masked;
      tdName.appendChild(sub);
    }
    tr.appendChild(tdName);

    const tdCode = document.createElement("td");
    const codeEl = document.createElement("code");
    codeEl.textContent = amb.referralCode;
    tdCode.appendChild(codeEl);
    tr.appendChild(tdCode);

    tr.appendChild(
      makeCell(`${amb.issuedFreeBars} (${amb.referralCount} qual.)`, "num"),
    );
    tr.appendChild(
      makeCell(
        `${amb.activeFreeBarVouchers} active · ${amb.pointsBalance} pts`,
        "num",
      ),
    );

    const tdAction = document.createElement("td");
    const printLink = document.createElement("a");
    printLink.className = "growth-print-link";
    printLink.href = amb.cardPrintUrl;
    printLink.textContent = "Print QR Cards";
    tdAction.appendChild(printLink);
    tr.appendChild(tdAction);

    tbody.appendChild(tr);
  }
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
  const tableBody = host.querySelector<HTMLTableSectionElement>(
    "[data-ambassadors-body]",
  );
  const countBadge = host.querySelector<HTMLElement>(
    "[data-ambassadors-count]",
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

      const refresh = await fetch("/api/admin/ambassadors?limit=25&offset=0", {
        mode: "same-origin",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      if (refresh.ok) {
        const workspace = (await refresh.json()) as AdminAmbassadorsWorkspace;
        renderAmbassadorsTable(
          tableBody,
          countBadge,
          workspace.ambassadors,
          workspace.total,
        );
      }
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
  const bpsHint = form.querySelector<HTMLElement>("[data-bps-hint]");
  const minSpendHint = form.querySelector<HTMLElement>("[data-min-spend-hint]");
  const freeBarHint = form.querySelector<HTMLElement>("[data-free-bar-hint]");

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

  const syncHints = () => {
    if (bpsHint && referredDiscountBps) {
      const val = Number.parseInt(referredDiscountBps.value, 10);
      bpsHint.textContent = Number.isFinite(val)
        ? `Currently ${formatBpsPercent(val)} off referred first bar (100–5000 bps).`
        : "Enter 100–5000 basis points (2500 = 25%).";
    }
    if (minSpendHint && minQualifyingReferralMinor) {
      const val = Number.parseInt(minQualifyingReferralMinor.value, 10);
      minSpendHint.textContent = Number.isFinite(val)
        ? `Currently ${formatMinorUsd(val)} minimum qualifying subtotal ($0.00 = any paid bar).`
        : "Enter cents (0 = any paid bar, 1500 = $15.00).";
    }
    if (freeBarHint && freeBarMaxValueMinor) {
      const val = Number.parseInt(freeBarMaxValueMinor.value, 10);
      freeBarHint.textContent = Number.isFinite(val)
        ? `Currently ${formatMinorUsd(val)} max voucher value (100–10000 cents).`
        : "Enter cents (1200 = $12.00).";
    }
  };

  for (const el of form.querySelectorAll<HTMLInputElement>("input")) {
    el.addEventListener("input", () => {
      resetOp();
      syncHints();
    });
    el.addEventListener("change", () => {
      resetOp();
      syncHints();
    });
  }
  syncHints();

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
