import assert from "node:assert/strict";
import { test } from "node:test";
import { calculateMenuPrice, canDiscount } from "../src/modules/restaurants/menuPricing.js";

test("promotion prices use integer savings and expire at the exact boundary", () => {
  const end = new Date("2026-12-27T00:00:00Z");
  const row = { price_cents: 1001, discount_percent: 20, discount_ends_at: end };
  assert.deepEqual(calculateMenuPrice(row, end.getTime()-1), {
    price_cents: 801, base_price_cents: 1001,
    promotion: { discount_percent: 20, ends_at: end.toISOString(), savings_cents: 200 },
  });
  for (const now of [end.getTime(), end.getTime()+1]) {
    assert.deepEqual(calculateMenuPrice(row, now), {
      price_cents: 1001, base_price_cents: 1001, promotion: null,
    });
  }
  assert.equal(row.price_cents, 1001);
  assert.equal(canDiscount(1, 50), false);
  assert.equal(canDiscount(2, 50), true);
  assert.equal(calculateMenuPrice({ price_cents: 0 }, end.getTime()).promotion, null);
});
