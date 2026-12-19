// Single definition of "needs attention" so the navbar badge and the orders
// filter cannot disagree. Unqualified columns: use against the `orders` table
// and wrap in parentheses when combining with other conditions.
export const ORDER_ATTENTION_SQL =
  "state = 'reconciliation_required' OR dispute_state = 'needs_response' OR reconciliation_reason IS NOT NULL";
