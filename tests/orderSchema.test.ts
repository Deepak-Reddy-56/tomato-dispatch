import { it } from "node:test";
import { createOrderSchema } from "../src/modules/orders/orderSchema";
import assert from "node:assert/strict";

it("accepts a valid order", () => {
    const result = createOrderSchema.safeParse({
        restaurant_id: "550e8400-e29b-41d4-a716-446655440000",
        delivery_location: { latitude: 40.7128, longitude: -74.006 },
        items: [{
            menu_item_id: "550e8400-e29b-41d4-a716-446655440001",
            quantity: 2,
        }],
    });
    assert.equal(result.success, true);
});

it("rejects an order with no items", () => {
    const result = createOrderSchema.safeParse({
        restaurant_id: "550e8400-e29b-41d4-a716-446655440000",
        delivery_location: { latitude: 40.7128, longitude: -74.006 },
        items: [],
    });
    assert.equal(result.success, false);
});

it("rejects an order with 0 quantity", () => {
    const result = createOrderSchema.safeParse({
        restaurant_id: "550e8400-e29b-41d4-a716-446655440000",
        delivery_location: { latitude: 40.7128, longitude: -74.006 },
        items: [{
            menu_item_id: "550e8400-e29b-41d4-a716-446655440001",
            quantity: 0,
        }],
    });
    assert.equal(result.success, false);
});

it("rejects an order with more than 100 lines", () => {
    const result = createOrderSchema.safeParse({
        restaurant_id: "550e8400-e29b-41d4-a716-446655440000",
        delivery_location: { latitude: 40.7128, longitude: -74.006 },
        items: Array.from({ length: 101 }, () => ({
            menu_item_id: "550e8400-e29b-41d4-a716-446655440001",
            quantity: 1,
        })),
    });
    assert.equal(result.success, false);
});

it("rejects a quantity over 1000", () => {
    const result = createOrderSchema.safeParse({
        restaurant_id: "550e8400-e29b-41d4-a716-446655440000",
        delivery_location: { latitude: 40.7128, longitude: -74.006 },
        items: [{
            menu_item_id: "550e8400-e29b-41d4-a716-446655440001",
            quantity: 1001,
        }],
    });
    assert.equal(result.success, false);
});

it("rejects an order without a delivery location", () => {
    const result = createOrderSchema.safeParse({
        restaurant_id: "550e8400-e29b-41d4-a716-446655440000",
        items: [{
            menu_item_id: "550e8400-e29b-41d4-a716-446655440001",
            quantity: 1,
        }],
    });
    assert.equal(result.success, false);
});
