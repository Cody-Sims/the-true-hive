import {
  describeOrderPoints,
  type HoneycombProgress,
} from "../domain/loyalty.ts";
import type {
  BuyerRewardsSummary,
  ClaimFreeBarVoucherResult,
  LoyaltyLedgerEntrySummary,
  LoyaltyVoucherSummary,
} from "../server/growth/loyalty.ts";

export const PENDING_PROMO_STORAGE_KEY = "true-hive:pending-promo-code";

interface RewardsSummaryPayload extends BuyerRewardsSummary {
  csrfToken?: string;
  authMode?: "member" | "buyer";
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatMoney(minor: number | null): string {
  if (minor === null || !Number.isFinite(minor)) return "$12.00";
  return `$${(minor / 100).toFixed(2)}`;
}

function hexPoints(cx: number, cy: number, r: number): string {
  const coords: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = ((60 * i - 30) * Math.PI) / 180;
    coords.push(
      `${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`,
    );
  }
  return coords.join(" ");
}

export function storePendingPromoCode(
  code: string,
  storage?: Pick<Storage, "setItem">,
): boolean {
  const normalized = code.trim().toUpperCase();
  if (!normalized) return false;
  try {
    const target =
      storage ??
      (typeof window !== "undefined" ? window.sessionStorage : undefined);
    if (!target) return false;
    target.setItem(PENDING_PROMO_STORAGE_KEY, normalized);
    return true;
  } catch {
    return false;
  }
}

export function buildHoneycombSvgMarkup(
  progress: HoneycombProgress,
  idPrefix = "hive-hex",
): string {
  const r = 44;
  const cy = 62;
  const defs: string[] = [];
  const shapes: string[] = [];

  for (const [idx, cell] of progress.cells.entries()) {
    const cx = 62 + idx * 104;
    const poly = hexPoints(cx, cy, r);
    const clipId = `${idPrefix}-clip-${cell.index}`;
    const topY = cy - r;
    const totalH = r * 2;
    const fillH = (totalH * cell.percent) / 100;
    const fillY = topY + (totalH - fillH);

    defs.push(
      `<clipPath id="${escapeHtml(clipId)}"><polygon points="${poly}" /></clipPath>`,
    );

    const isFull = cell.fill === "full";
    const isEmpty = cell.fill === "empty";
    const label = isFull
      ? "FULL"
      : cell.fill === "partial"
        ? cell.percent === 50
          ? "HALF"
          : `${cell.percent}%`
        : "OPEN";

    shapes.push(`
      <g data-honeycomb-cell="${cell.index}" data-cell-fill="${cell.fill}">
        <polygon points="${poly}" fill="#f8eed9" stroke="#8a5607" stroke-width="${isEmpty ? "2" : "2.5"}"${isEmpty ? ' stroke-dasharray="5 4"' : ""} />
        ${
          fillH > 0
            ? `<rect x="${cx - r}" y="${fillY.toFixed(1)}" width="${r * 2}" height="${fillH.toFixed(1)}" fill="#fae3b2" clip-path="url(#${escapeHtml(clipId)})" />
               <rect x="${cx - r}" y="${fillY.toFixed(1)}" width="${r * 2}" height="${Math.min(fillH, 8).toFixed(1)}" fill="#d89b2b" clip-path="url(#${escapeHtml(clipId)})" />`
            : ""
        }
        <polygon points="${poly}" fill="none" stroke="${isFull ? "#994a04" : "#8a5607"}" stroke-width="${isFull ? "3" : "2"}"${isEmpty ? ' stroke-dasharray="5 4"' : ""} />
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" font-size="16" font-weight="800" fill="#1f1711">${cell.pointsInCell > 0 ? cell.pointsInCell : "--"}</text>
        <text x="${cx}" y="${cy + 15}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#5b4c3f">${label}</text>
      </g>
    `);
  }

  const fullCount = progress.cells.filter((c) => c.fill === "full").length;
  const partialCount = progress.cells.filter(
    (c) => c.fill === "partial",
  ).length;
  const emptyCount = progress.cells.filter((c) => c.fill === "empty").length;
  const unlocked = progress.redeemableFreeBars > 0;
  const ariaLabel = `5-cell Honeycomb stamp card: ${progress.pointsBalance} of ${progress.pointsForFreeBar} Hive Points (${fullCount} full, ${partialCount} partial, ${emptyCount} empty cells; ${unlocked ? "Free 4 oz Bar unlocked" : `${progress.pointsRemaining} points to a Free 4 oz Bar`})`;

  return `<svg viewBox="0 0 656 124" role="img" aria-label="${escapeHtml(ariaLabel)}">
    <defs>${defs.join("")}</defs>
    ${shapes.join("")}
    <path d="M518 62 H534 M528 56 L534 62 L528 68" fill="none" stroke="var(--eyebrow-ink, #8a5607)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" />
    <g transform="translate(540, 24)" data-honeycomb-milestone="${unlocked ? "unlocked" : "locked"}">
      <rect width="108" height="76" rx="12" fill="${unlocked ? "#24573b" : "#f8eed9"}" stroke="${unlocked ? "#24573b" : "#8a5607"}" stroke-width="2" />
      <text x="54" y="33" text-anchor="middle" font-size="12" font-weight="800" fill="${unlocked ? "#ffffff" : "#1f1711"}">FREE 4 oz</text>
      <text x="54" y="51" text-anchor="middle" font-size="11.5" font-weight="800" fill="${unlocked ? "#fae3b2" : "#994a04"}">${unlocked ? "BAR READY" : `BAR @ ${progress.pointsForFreeBar}`}</text>
    </g>
  </svg>`;
}

function statusMeta(summary: BuyerRewardsSummary): {
  badge: string;
  tone: "ready" | "gold" | "muted";
  copy: string;
} {
  const { pointsBalance, policy, progress } = summary;
  if (!summary.loyaltyEnabled) {
    return {
      badge: "Hive Points Paused",
      tone: "muted",
      copy: "Your earned points remain safely preserved on your account while redemptions are paused.",
    };
  }
  if (pointsBalance >= policy.pointsForFreeBar) {
    return {
      badge: "Free Bar Ready to Claim!",
      tone: "ready",
      copy: "All 5 honeycomb cells are filled! Claim your single-use Free Bar voucher below and apply it in your cart for $0.00 local pickup.",
    };
  }
  if (
    policy.feedbackBonusPoints > 0 &&
    pointsBalance === policy.feedbackBonusPoints
  ) {
    return {
      badge: "Endowed Progress Active",
      tone: "gold",
      copy: `Your +${policy.feedbackBonusPoints} pt tester feedback head start fills half of Cell 1. Earn ${progress.pointsRemaining} more points for a Free 4 oz Bar.`,
    };
  }
  if (pointsBalance > 0) {
    const pct = Math.round(
      (progress.cyclePoints / policy.pointsForFreeBar) * 100,
    );
    return {
      badge: `${pct}% Toward Free Bar`,
      tone: "gold",
      copy: `Every full-size 4 oz bar earns ${policy.pointsPerBar} Hive Points. Earn ${progress.pointsRemaining} more points to unlock your next Free 4 oz Bar.`,
    };
  }
  return {
    badge: `0 / ${policy.honeycombCells} Honeycomb Cells`,
    tone: "muted",
    copy: `Earn +${policy.pointsPerBar} Hive Points per paid 4 oz bar — or submit a verified 60-second tester feedback card for an immediate +${policy.feedbackBonusPoints} pt head start.`,
  };
}

function renderVouchersMarkup(
  vouchers: readonly LoyaltyVoucherSummary[],
  pointsForFreeBar: number,
  honeycombCells: number,
): string {
  if (!vouchers.length) {
    return `<p class="rewards-empty">No active vouchers yet. Fill all ${honeycombCells} honeycomb cells (${pointsForFreeBar} pts) to mint a single-use Free 4 oz Bar code.</p>`;
  }
  return vouchers
    .map(
      (v) => `
      <div class="rewards-voucher-row" data-voucher-code="${escapeHtml(v.code)}">
        <div class="rewards-voucher-meta">
          <code class="rewards-code">${escapeHtml(v.code)}</code>
          <span class="rewards-muted">Free 4 oz Bar (up to ${escapeHtml(formatMoney(v.maxValueMinor))})</span>
        </div>
        <div class="rewards-voucher-actions">
          <button type="button" class="rewards-btn rewards-btn-secondary" data-copy-voucher="${escapeHtml(v.code)}">
            Copy code
          </button>
          <button type="button" class="rewards-btn rewards-btn-primary" data-apply-voucher="${escapeHtml(v.code)}">
            Apply to cart
          </button>
        </div>
      </div>`,
    )
    .join("");
}

function renderLedgerMarkup(
  entries: readonly LoyaltyLedgerEntrySummary[],
): string {
  if (!entries.length) {
    return `<li class="rewards-empty">No Hive Points activity recorded yet.</li>`;
  }
  return entries
    .map((entry) => {
      const sign = entry.pointsDelta > 0 ? "+" : "";
      const dateStr = new Date(entry.createdAt).toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
      return `
      <li class="rewards-ledger-item">
        <div class="rewards-ledger-main">
          <strong>${escapeHtml(entry.reason)}</strong>
          <span class="rewards-muted">${escapeHtml(dateStr)} · Balance: ${entry.balanceAfter} pts</span>
        </div>
        <span class="rewards-delta" data-delta-sign="${entry.pointsDelta > 0 ? "pos" : "neg"}">
          ${sign}${entry.pointsDelta} pts
        </span>
      </li>`;
    })
    .join("");
}

function initRewardsRoot(root: HTMLElement) {
  let csrfToken: string | null = null;
  let authMode: "member" | "buyer" = "buyer";
  let pendingOperationId: string | null = null;
  let referralUrl = root.dataset.rewardsReferralUrl || "";
  const idPrefix = root.dataset.rewardsSvgPrefix || "hive-hex";

  const balanceEl = root.querySelector<HTMLElement>("[data-rewards-balance]");
  const badgeEl = root.querySelector<HTMLElement>(
    "[data-rewards-status-badge]",
  );
  const svgHost = root.querySelector<HTMLElement>("[data-rewards-svg-host]");
  const copyEl = root.querySelector<HTMLElement>(
    "[data-rewards-progress-copy]",
  );
  const claimBtn = root.querySelector<HTMLButtonElement>(
    "[data-rewards-claim]",
  );
  const feedbackEl = root.querySelector<HTMLElement>("[data-rewards-feedback]");
  const vouchersCountEl = root.querySelector<HTMLElement>(
    "[data-rewards-vouchers-count]",
  );
  const vouchersListEl = root.querySelector<HTMLElement>(
    "[data-rewards-vouchers-list]",
  );
  const referralPanelEl = root.querySelector<HTMLElement>(
    "[data-rewards-referral-panel]",
  );
  const referralCodeEl = root.querySelector<HTMLElement>(
    "[data-rewards-referral-url]",
  );
  const shareStatusEl = root.querySelector<HTMLElement>(
    "[data-rewards-share-status]",
  );
  const ledgerListEl = root.querySelector<HTMLElement>(
    "[data-rewards-ledger-list]",
  );

  const announce = (message: string, isError = false) => {
    if (!feedbackEl) return;
    feedbackEl.textContent = message;
    feedbackEl.dataset.tone = isError ? "error" : "ok";
    feedbackEl.hidden = !message;
    if (message) feedbackEl.focus();
  };

  const announceShare = (message: string) => {
    if (!shareStatusEl) return;
    shareStatusEl.textContent = message;
  };

  const applySummary = (summary: RewardsSummaryPayload) => {
    if (typeof summary.csrfToken === "string" && summary.csrfToken) {
      csrfToken = summary.csrfToken;
    }
    if (summary.authMode === "member" || summary.authMode === "buyer") {
      authMode = summary.authMode;
    }
    if (summary.orderPointsEarned !== undefined) {
      // Buyer-cookie summaries carry only this order's points, never a balance.
      const notice = describeOrderPoints(
        summary.orderPointsEarned,
        summary.loyaltyEnabled,
      );
      if (balanceEl) balanceEl.textContent = notice.heading;
      if (copyEl) copyEl.textContent = notice.copy;
      return;
    }
    const meta = statusMeta(summary);
    if (balanceEl) {
      balanceEl.textContent = `${summary.pointsBalance} / ${summary.policy.pointsForFreeBar} Hive Points`;
    }
    if (badgeEl) {
      badgeEl.textContent = meta.badge;
      badgeEl.dataset.tone = meta.tone;
    }
    if (svgHost) {
      svgHost.innerHTML = buildHoneycombSvgMarkup(summary.progress, idPrefix);
    }
    if (copyEl) {
      copyEl.textContent = meta.copy;
    }
    if (claimBtn) {
      const canClaim =
        summary.enrolled &&
        summary.loyaltyEnabled &&
        summary.pointsBalance >= summary.policy.pointsForFreeBar;
      claimBtn.disabled = !canClaim;
      claimBtn.textContent = canClaim
        ? `Claim Free Bar Voucher (${summary.policy.pointsForFreeBar} pts)`
        : summary.loyaltyEnabled
          ? `Redeem Free Bar (need ${summary.progress.pointsRemaining} more pts)`
          : "Redemptions currently paused";
    }
    if (vouchersCountEl) {
      vouchersCountEl.textContent = `${summary.activeVouchers.length} active`;
    }
    if (vouchersListEl) {
      vouchersListEl.innerHTML = renderVouchersMarkup(
        summary.activeVouchers,
        summary.policy.pointsForFreeBar,
        summary.policy.honeycombCells,
      );
    }
    if (summary.referralUrl) {
      referralUrl = summary.referralUrl;
      root.dataset.rewardsReferralUrl = summary.referralUrl;
      if (referralCodeEl) referralCodeEl.textContent = summary.referralUrl;
      if (referralPanelEl) referralPanelEl.hidden = false;
    }
    if (ledgerListEl) {
      ledgerListEl.innerHTML = renderLedgerMarkup(summary.recentLedger);
    }
  };

  const fetchSummary = async (): Promise<RewardsSummaryPayload | null> => {
    try {
      const response = await fetch("/api/rewards/summary", {
        method: "GET",
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!response.ok) return null;
      const data = (await response.json()) as RewardsSummaryPayload;
      applySummary(data);
      return data;
    } catch {
      return null;
    }
  };

  const copyText = async (
    value: string,
    onDone: (msg: string) => void,
    label: string,
  ) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        onDone(`${label} copied.`);
        return;
      }
    } catch {
      // Fallback below when clipboard access is unavailable.
    }
    onDone(`Copy manually: ${value}`);
  };

  claimBtn?.addEventListener("click", async () => {
    if (claimBtn.disabled) return;
    claimBtn.disabled = true;
    root.setAttribute("aria-busy", "true");
    try {
      if (!csrfToken) {
        await fetchSummary();
      }
      if (!csrfToken) {
        announce(
          "Could not verify your same-browser checkout session. Refresh this page and try again.",
          true,
        );
        claimBtn.disabled = false;
        return;
      }
      const csrfHeader =
        authMode === "member" ? "X-Member-CSRF" : "X-Pickup-CSRF";
      pendingOperationId = pendingOperationId ?? crypto.randomUUID();
      const response = await fetch("/api/rewards/claim", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          [csrfHeader]: csrfToken,
        },
        body: JSON.stringify({ operationId: pendingOperationId }),
      });
      const payload = (await response.json().catch(() => ({}))) as Partial<
        ClaimFreeBarVoucherResult & {
          error?: { code?: string; message?: string };
        }
      >;
      if (!response.ok) {
        if (response.status >= 400 && response.status < 500) {
          pendingOperationId = null;
        }
        announce(
          payload.error?.message ||
            "Could not claim your Free Bar voucher right now. Please try again.",
          true,
        );
        await fetchSummary();
        return;
      }
      pendingOperationId = null;
      const code = payload.voucher?.code ?? "FREE";
      announce(
        `Free Bar voucher ${code} claimed! Click "Apply to cart" to redeem it for $0.00 local pickup.`,
      );
      await fetchSummary();
    } catch {
      announce(
        "Could not reach The True Hive server. Click Claim again to retry safely.",
        true,
      );
      claimBtn.disabled = false;
    } finally {
      root.removeAttribute("aria-busy");
    }
  });

  root.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const copyVoucherBtn = target.closest<HTMLButtonElement>(
      "[data-copy-voucher]",
    );
    if (copyVoucherBtn) {
      const code = copyVoucherBtn.dataset.copyVoucher ?? "";
      if (code) {
        await copyText(code, (msg) => announce(msg), `Voucher ${code}`);
      }
      return;
    }

    const applyVoucherBtn = target.closest<HTMLButtonElement>(
      "[data-apply-voucher]",
    );
    if (applyVoucherBtn) {
      const code = applyVoucherBtn.dataset.applyVoucher ?? "";
      if (code) {
        storePendingPromoCode(code);
        window.location.assign("/cart");
      }
      return;
    }

    const copyRefBtn = target.closest<HTMLButtonElement>(
      "[data-copy-referral-link]",
    );
    if (copyRefBtn && referralUrl) {
      await copyText(referralUrl, announceShare, "Referral link");
      return;
    }

    const shareRefBtn = target.closest<HTMLButtonElement>(
      "[data-share-referral-link]",
    );
    if (shareRefBtn && referralUrl) {
      if (typeof navigator.share === "function") {
        try {
          await navigator.share({
            title: "The True Hive — 25% off your first soap bar",
            text: "Friends get 25% off their first True Hive bar — and I earn a free bar when you order.",
            url: referralUrl,
          });
          announceShare("Referral link shared.");
          return;
        } catch {
          // User cancelled share sheet or platform denied; fall back to copy.
        }
      }
      await copyText(referralUrl, announceShare, "Referral link");
    }
  });

  if (root.dataset.rewardsHydrate === "true") {
    void fetchSummary();
  }
}

if (typeof document !== "undefined") {
  document
    .querySelectorAll<HTMLElement>("[data-rewards-root]")
    .forEach((root) => initRewardsRoot(root));
}
