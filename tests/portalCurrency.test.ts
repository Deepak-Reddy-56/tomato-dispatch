import assert from "node:assert/strict";
import { test } from "node:test";
import { money } from "../frontend/src/api.js";

test("application money is formatted as INR from integer paise, using Indian grouping", () => {
  assert.equal(money(0), "₹0.00");
  assert.equal(money(1), "₹0.01");
  assert.equal(money(50000), "₹500.00");
  assert.equal(money(12345678), "₹1,23,456.78");
});
