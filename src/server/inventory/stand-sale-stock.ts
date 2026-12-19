import type { Pool } from "pg";
import type { SaleStock } from "../../domain/stand-sales.ts";

/** Sellable units and price per variant and active location, for the stand-sale entry list (read only). */
export async function getStandSaleStock(pool: Pool): Promise<SaleStock> {
  const rows = (
    await pool.query<{
      variantKey: string;
      priceMinor: number | null;
      locationKey: string | null;
      onHand: number | null;
      held: number | null;
      committed: number | null;
      unavailable: number | null;
    }>(
      `SELECT v.variant_key AS "variantKey",
              v.price_minor AS "priceMinor",
              loc.location_key AS "locationKey",
              l.on_hand AS "onHand",
              l.held,
              l.committed,
              l.unavailable
         FROM product_variants v
         JOIN products p ON p.product_key = v.product_key
         LEFT JOIN inventory_levels l ON l.variant_key = v.variant_key
         LEFT JOIN inventory_locations loc
           ON loc.location_key = l.location_key AND loc.active
        WHERE NOT p.archived AND v.active
        ORDER BY v.variant_key, loc.location_key`,
    )
  ).rows;
  const stock: SaleStock = {};
  for (const row of rows) {
    const entry = (stock[row.variantKey] ??= {
      priceMinor: row.priceMinor,
      levels: {},
    });
    if (row.locationKey && row.onHand !== null) {
      entry.levels[row.locationKey] = {
        onHand: row.onHand,
        sellable: Math.max(
          0,
          row.onHand -
            (row.held ?? 0) -
            (row.committed ?? 0) -
            (row.unavailable ?? 0),
        ),
      };
    }
  }
  return stock;
}
