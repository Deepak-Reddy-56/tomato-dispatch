import { useState, type FormEvent } from "react";
import { type Item, json } from "./api";
import { MenuPrice } from "./menuPrice";
import { useAuth } from "./auth";
import { Empty, ErrorText, Panel, useAction } from "./components";

export function RestaurantPromotions({ items }: { items: Item[] }) {
  const { api } = useAuth();
  const [itemId,setItemId] = useState("");
  const [search,setSearch] = useState("");
  const [discount,setDiscount] = useState("10");
  const [hours,setHours] = useState("24");
  const publish = useAction(async () =>
    api("/api/portal/menu/"+itemId+"/promotion", json({discount_percent:Number(discount),duration_hours:Number(hours)}, "PUT")),
    [["menu"],["deals"]],
  );
  const remove = useAction((id: string) => api("/api/portal/menu/"+id+"/promotion",{method:"DELETE"}), [["menu"],["deals"]]);
  const available = items.filter(item => item.available);
  const selected = available.some(item => item.id === itemId);
  const active = items.filter(item => item.promotion);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (selected) publish.mutate(undefined);
  }
  return <Panel id="promotions" title="Menu promotions" subtitle="Publish a time-limited discount. Checkout applies it automatically until expiry.">
    {available.length ? <form className="form" onSubmit={submit}>
      <label>Find menu item<input placeholder="Search available items" value={search} onChange={event=>setSearch(event.target.value)}/></label>
      <label>Menu item
        <select aria-label="Menu item" value={selected ? itemId : ""} onChange={event=>setItemId(event.target.value)} required>
          <option value="">Choose an item</option>
          {available.filter(item=>item.id === itemId || item.name.toLowerCase().includes(search.toLowerCase())).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>
      <div className="two">
        <label>Discount (%)<input type="number" value={discount} onChange={e=>setDiscount(e.target.value)} min={1} max={50} step={1} required/></label>
        <label>Duration (hours)<input type="number" value={hours} onChange={e=>setHours(e.target.value)} min={1} max={168} step={1} required/></label>
      </div>
      <button disabled={!selected || publish.isPending}>Publish discount</button>
      <ErrorText error={publish.error}/>
      {publish.isSuccess && <p className="success" role="status">Discount published.</p>}
    </form> : <Empty>Make a menu item available before publishing a discount.</Empty>}
    <h3>Active discounts</h3>
    {active.length ? active.map(item=><div className="menu-row promotion-row" key={item.id}>
      <div><strong>{item.name}</strong><small>Ends {new Date(item.promotion!.ends_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"})} IST</small><MenuPrice item={item}/>{!item.available && <small className="muted">Hidden from customers until available again.</small>}</div>
      <button className="secondary" type="button" disabled={remove.isPending} onClick={()=>remove.mutate(item.id)}>End discount</button>
    </div>) : <Empty>No live discounts.</Empty>}
    <ErrorText error={remove.error}/>
  </Panel>;
}
