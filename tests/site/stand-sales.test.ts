import assert from "node:assert/strict";
import test from "node:test";
import {
  partitionSaleVariants,
  saleTotal,
  sellableAt,
  soldDate,
  sortStandSales,
  standSaleChannelLabel,
  type SaleStock,
} from "../../src/domain/stand-sales.ts";

const stock: SaleStock = {
  a: { priceMinor: 500, levels: { studio: { onHand: 3, sellable: 3 } } },
  b: { priceMinor: null, levels: { studio: { onHand: 9, sellable: 9 } } },
  c: { priceMinor: 700, levels: {} },
  d: { priceMinor: 700, levels: { studio: { onHand: 3, sellable: 3 } } },
};
const variants = ["a", "b", "c", "d"].map((key) => ({ key }));

test("stand-sale entry lists in-stock variants first, most sellable first, and moves the rest aside", () => {
  const split = partitionSaleVariants(variants, stock, "studio");
  assert.deepEqual(
    split.inStock.map((v) => v.key),
    ["b", "a", "d"],
  );
  assert.deepEqual(
    split.outOfStock.map((v) => v.key),
    ["c"],
  );
  assert.deepEqual(
    partitionSaleVariants(variants, stock, "elsewhere").inStock,
    [],
  );
  assert.equal(
    partitionSaleVariants(variants, null, "studio").inStock.length,
    4,
  );
  assert.equal(sellableAt(stock, "c", "studio"), 0);
  assert.equal(sellableAt(null, "c", "studio"), null);
});

test("the tally total prices what is sold and refuses to guess a missing price", () => {
  assert.deepEqual(saleTotal({ a: 2, d: 1 }, stock), {
    units: 3,
    valueMinor: 1700,
  });
  assert.deepEqual(saleTotal({ a: 2, b: 1 }, stock), {
    units: 3,
    valueMinor: null,
  });
  assert.deepEqual(saleTotal({ a: 0 }, stock), { units: 0, valueMinor: 0 });
});

test("recent stand sales sort by sale date and read the stored calendar day", () => {
  const sales = [
    { id: 1, soldAt: "2026-12-12T00:00:00.000Z" },
    { id: 2, soldAt: "2026-12-18T00:00:00.000Z" },
    { id: 3, soldAt: "2026-12-15T00:00:00.000Z" },
    { id: 4, soldAt: "2026-12-15T00:00:00.000Z" },
  ];
  assert.deepEqual(
    sortStandSales(sales).map((sale) => sale.id),
    [2, 3, 4, 1],
  );
  assert.equal(soldDate("2026-12-18T00:00:00.000Z"), "2026-12-18");
  assert.equal(soldDate("nonsense"), "");
});

test("channel labels are sentence case and unknown channels are humanised", () => {
  assert.equal(standSaleChannelLabel("farmers_market"), "Farmers market");
  assert.equal(standSaleChannelLabel("in_person"), "In person");
  assert.equal(standSaleChannelLabel("pop_up"), "Pop up");
});
