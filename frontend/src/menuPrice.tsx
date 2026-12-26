import { type Item, money } from "./api";

export function MenuPrice({ item }: { item: Item }) {
  return <div className="menu-price">
    {item.promotion && <><del>{money(item.base_price_cents ?? item.price_cents)}</del>
      <span className="badge green">{item.promotion.discount_percent}% off</span></>}
    <strong>{money(item.price_cents)}</strong>
  </div>;
}
