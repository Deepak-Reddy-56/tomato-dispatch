/** Integer-cent pricing shared by catalog projection, promotions and checkout.
 * Evaluate against one server time per operation, after checkout row locks.
 * No prices or promotion percentages are accepted from the checkout client.
 */
export type CatalogPrice = {
  price_cents: number;
  discount_percent?: number;
  discount_ends_at?: Date | null;
};

export function calculateMenuPrice(item: CatalogPrice, now: number) {
  const base = item.price_cents;
  const discount = item.discount_percent ?? 0;
  const active = discount > 0 && item.discount_ends_at != null
    && item.discount_ends_at.getTime() > now;
  const savings = active ? Math.floor(base * discount / 100) : 0;
  return {
    price_cents: base - savings,
    base_price_cents: base,
    promotion: savings > 0 && item.discount_ends_at
      ? { discount_percent: discount, ends_at: item.discount_ends_at.toISOString(), savings_cents: savings }
      : null,
  };
}

export function canDiscount(basePriceCents: number, discountPercent: number): boolean {
  return Math.floor(basePriceCents * discountPercent / 100) >= 1;
}
