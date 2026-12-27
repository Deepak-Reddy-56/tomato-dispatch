import { useState, type FormEvent } from "react";
import { type Item, json } from "./api";
import { MenuPhoto } from "./menuPhoto";
import { MenuPrice } from "./menuPrice";
import { useAuth } from "./auth";
import { Empty, ErrorText, PageHead, useAction } from "./components";

const durations = [["24", "1 day"], ["72", "3 days"], ["168", "7 days"]];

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
  const chosen = available.find(item => item.id === itemId);
  return <section className="page-section" id="promotions">
    <PageHead title="Promotions" subtitle="Checkout applies a live discount automatically until it ends."/>
    <div className="with-aside">
      <div className="aside-main">
        <h2>Active discounts</h2>
        <ErrorText error={remove.error}/>
        {active.length ? <div className="rows">{active.map(item=><article className="promotion-row" key={item.id}>
          <MenuPhoto item={item}/>
          <div><strong>{item.name}</strong><MenuPrice item={item}/>
            <small>Ends {new Date(item.promotion!.ends_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"})} IST</small>
            {!item.available && <small>Hidden from customers until available again.</small>}</div>
          <button className="secondary" type="button" disabled={remove.isPending} onClick={()=>remove.mutate(item.id)}>End discount</button>
        </article>)}</div> : <Empty>No live discounts.</Empty>}
      </div>
      {available.length ? <form className="form panel" onSubmit={submit}>
        <h2>New discount</h2>
        {available.length > 8 && <label>Find menu item<input type="search" placeholder="Search available items" value={search} onChange={event=>setSearch(event.target.value)}/></label>}
        <label>Menu item
          <select aria-label="Menu item" value={selected ? itemId : ""} onChange={event=>setItemId(event.target.value)} required>
            <option value="">Choose an item</option>
            {available.filter(item=>item.id === itemId || item.name.toLowerCase().includes(search.toLowerCase())).map(item=><option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        {chosen && <div className="chosen-item"><span>Current price</span><MenuPrice item={chosen}/></div>}
        <div className="field">
          <label>Discount (%)<input type="number" value={discount} onChange={e=>setDiscount(e.target.value)} min={1} max={50} step={1} required/></label>
          <div className="chips" role="group" aria-label="Quick percentages">{["10","20","30"].map(value =>
            <button key={value} type="button" aria-pressed={discount === value} onClick={()=>setDiscount(value)}>{value}%</button>)}</div>
          <small>Whole numbers from 1 to 50.</small>
        </div>
        <div className="field">
          <label>Duration (hours)<input type="number" value={hours} onChange={e=>setHours(e.target.value)} min={1} max={168} step={1} required/></label>
          <div className="chips" role="group" aria-label="Quick lengths">{durations.map(([value,label]) =>
            <button key={value} type="button" aria-pressed={hours === value} onClick={()=>setHours(value)}>{label}</button>)}</div>
          <small>Up to 168 hours, which is 7 days.</small>
        </div>
        {chosen?.promotion && <p className="callout">This dish already has a live discount. Publishing replaces it.</p>}
        <button disabled={!selected || publish.isPending}>{publish.isPending ? "Publishing…" : "Publish discount"}</button>
        <ErrorText error={publish.error}/>
        {publish.isSuccess && <p className="success" role="status">Discount published.</p>}
      </form> : <Empty>Make a menu item available before publishing a discount.</Empty>}
    </div>
  </section>;
}
