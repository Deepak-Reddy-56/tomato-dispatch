import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AppError } from "../src/utils/errors.js";
import { priceOrder } from "../src/modules/orders/orderService.js";

const input = {
  restaurant_id: "550e8400-e29b-41d4-a716-446655440000",
  delivery_location: { latitude: 40.7128, longitude: -74.006 },
  items: [
    {
      menu_item_id: "550e8400-e29b-41d4-a716-446655440001",
      quantity: 2,
    },
    {
      menu_item_id: "550e8400-e29b-41d4-a716-446655440002",
      quantity: 1,
    },
  ],
};

describe("priceOrder", () => {
  it("calculates totals from database prices and preserves item snapshots", () => {
    const result = priceOrder(input, [
      {
        id: "550e8400-e29b-41d4-a716-446655440001",
        name: "Tomato soup",
        price_cents: 325,
      },
      {
        id: "550e8400-e29b-41d4-a716-446655440002",
        name: "Bread",
        price_cents: 150,
      },
    ]);

    assert.equal(result.totalCents, 800);
    assert.equal(result.items[0].unitPriceCents, 325);
    assert.equal(result.items[0].quantity, 2);
  });

  it("rejects an item that is not available", () => {
    assert.throws(
      () =>
        priceOrder(input, [
          {
            id: "550e8400-e29b-41d4-a716-446655440001",
            name: "Tomato soup",
            price_cents: 325,
          },
        ]),
      (error: unknown) =>
        error instanceof AppError && error.code === "MENU_ITEM_UNAVAILABLE",
    );
  });
});
