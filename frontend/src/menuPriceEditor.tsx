import { useState, type FormEvent } from "react";
import { json, type Item } from "./api";
import { useAuth } from "./auth";
import { ErrorText, useAction } from "./components";

export function MenuPriceEditor({ item }: { item: Item }) {
  const { api } = useAuth();
  const basePrice = item.base_price_cents ?? item.price_cents;
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState("");
  const update = useAction(async (priceCents: number) => {
    await api("/api/portal/menu/" + item.id + "/price", json({ price_cents: priceCents }, "PUT"));
    setEditing(false);
  }, [["menu"], ["deals"], ["restaurants"]]);

  const paise = Math.round(Number(price) * 100);
  const valid = /^\d+(?:\.\d{1,2})?$/.test(price) && paise >= 1 && paise <= 1000000;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (valid && paise !== basePrice && !update.isPending) update.mutate(paise);
  }

  return <div className="menu-price-editor">
    {editing ? <form className="form" onSubmit={submit}>
      <label>
        New base price (₹)
        <input type="number" min=".01" max="10000" step=".01" inputMode="decimal"
          value={price} onChange={event => setPrice(event.target.value)} required
          disabled={update.isPending} autoFocus />
      </label>
      {item.promotion && <small className="muted">The current discount percentage and end time stay unchanged.</small>}
      <div className="price-editor-actions">
        <button type="submit" disabled={!valid || paise === basePrice || update.isPending}>
          {update.isPending ? "Saving…" : "Save price"}
        </button>
        <button type="button" className="secondary" disabled={update.isPending}
          onClick={() => { update.reset(); setEditing(false); }}>Cancel</button>
      </div>
      <ErrorText error={update.error}/>
    </form> : <button type="button" className="link" aria-label={"Edit price: " + item.name}
      disabled={update.isPending}
      onClick={() => { update.reset(); setPrice((basePrice / 100).toFixed(2)); setEditing(true); }}>
      Edit price
    </button>}
    {update.isSuccess && !editing && <small className="success" role="status">Price updated.</small>}
  </div>;
}
