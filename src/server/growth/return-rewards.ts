import type { BuyerRewardsSummary } from "./loyalty.ts";

export interface ReturnRewardsDeps {
  /** The signed-in member, or null. A failure here is treated as "not signed in". */
  readMember(): Promise<{ customerId: string } | null>;
  memberSummary(customerId: string): Promise<BuyerRewardsSummary>;
  /** The checkout browser's buyer hash, or null; may throw for an ambiguous cookie. */
  readBuyer(): { hash: string } | null;
  buyerSummary(hash: string): Promise<BuyerRewardsSummary>;
  buyerHasPaidOrder(hash: string): Promise<boolean>;
}

export interface ReturnRewards {
  summary: BuyerRewardsSummary | null;
  show: boolean;
  /** True when this browser carries no usable checkout (buyer) cookie. */
  noBuyerSession: boolean;
}

/**
 * Rewards shown on the checkout return page. A signed-in member always gets their own account
 * summary, exactly like /rewards and /api/rewards/summary, so a member who also holds a buyer
 * cookie never sees the guest, order-scoped card. Everyone else sees only points from their own
 * orders (buyer cookie). Lookup failures never block the pickup page.
 */
export async function resolveReturnRewards(
  deps: ReturnRewardsDeps,
): Promise<ReturnRewards> {
  let buyer: { hash: string } | null = null;
  try {
    buyer = deps.readBuyer();
  } catch {
    buyer = null;
  }
  const noBuyerSession = !buyer;
  let member: { customerId: string } | null = null;
  try {
    member = await deps.readMember();
  } catch {
    member = null;
  }
  try {
    if (member)
      return {
        summary: await deps.memberSummary(member.customerId),
        show: true,
        noBuyerSession,
      };
    if (buyer) {
      const [summary, paid] = await Promise.all([
        deps.buyerSummary(buyer.hash),
        deps.buyerHasPaidOrder(buyer.hash),
      ]);
      if (summary.enrolled || paid)
        return { summary, show: true, noBuyerSession };
    }
  } catch {
    // Never block checkout pickup return if the rewards lookup is unavailable.
  }
  return { summary: null, show: false, noBuyerSession };
}
