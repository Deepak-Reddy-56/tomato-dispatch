import { FloatingAssistant } from "./assistant";
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { json, type Item } from "./api";
import { useAuth } from "./auth";
import { MenuPhotoEditor } from "./menuPhoto";
import { MenuPrice } from "./menuPrice";
import { MenuPriceEditor } from "./menuPriceEditor";
import { RestaurantPromotions } from "./restaurantPromotions";
import { RestaurantAnalytics } from "./restaurantAnalytics";
import {
  Empty,
  ErrorText,
  LocationForm,
  OrderList,
  PageHead,
  StatusAction,
  useAction,
  type Lane,
  type ViewProps,
} from "./components";

const kitchenLanes: Lane[] = [
  { title: "To accept", empty: "No paid orders waiting.", match: o => o.status === "PLACED" && o.payment_status === "SUCCEEDED" },
  { title: "Preparing", empty: "Nothing on the stove.", match: o => o.status === "ACCEPTED" },
  { title: "Ready for pickup", empty: "No orders waiting for a rider.", match: o => o.status === "READY" },
];
const menuFilters = { all: "All", available: "Available", unavailable: "Unavailable" };

export function Restaurant({ section }: ViewProps) {
  const { api, account } = useAuth();
  const menu = useQuery({
    queryKey: ["menu", account?.id],
    refetchInterval: 15000,
    queryFn: () =>
      api<{ items: Item[] }>("/api/restaurants/" + account!.id + "/menu"),
  });
  const [name, setName] = useState(""),
    [price, setPrice] = useState("");
  const [filter, setFilter] = useState<keyof typeof menuFilters>("all");
  const mutation = useAction(async () => {
    await api(
      "/api/portal/menu",
      json({ name, price_cents: Math.round(Number(price) * 100) }),
    );
    setName("");
    setPrice("");
  }, [["menu"]]);
  const availability = useAction((item: Item) =>
    api<Item>("/api/portal/menu/" + item.id + "/availability", json({ available: !item.available }, "PUT")),
    [["menu"], ["deals"], ["restaurants"]],
  );
  function submit(event: FormEvent) {
    event.preventDefault();
    mutation.mutate(undefined);
  }
  const items = menu.data?.items ?? [];
  const matches = (item: Item, by: keyof typeof menuFilters) => by === "all" || item.available === (by === "available");
  const shown = items.filter(item => matches(item, filter));
  return (
    <>
      {section === "orders" && <section className="page-section" id="orders">
        <PageHead title="Kitchen orders" subtitle="Accept paid orders, then mark them ready when a rider can collect."/>
        <OrderList
          lanes={kitchenLanes}
          action={(order) => (
            <>
              {order.status === "PLACED" &&
                order.payment_status === "SUCCEEDED" && (
                  <StatusAction
                    order={order}
                    status="ACCEPTED"
                    label="Accept"
                  />
                )}
              {order.status === "ACCEPTED" && (
                <StatusAction order={order} status="READY" label="Mark ready" className="success-action" />
              )}
              {["PLACED", "ACCEPTED", "READY"].includes(order.status) && (
                <StatusAction order={order} status="CANCELLED" label="Cancel" className="danger" />
              )}
            </>
          )}
        />
      </section>}
      {section === "analytics" && <RestaurantAnalytics/>}
      {section === "menu" && <section className="page-section" id="menu">
        <PageHead title="Menu" subtitle="Update dish prices or pause a dish when it sells out."/>
        <div className="with-aside">
          <div className="aside-main">
            {items.length > 0 && <div className="segmented" role="group" aria-label="Filter dishes">
              {(Object.keys(menuFilters) as (keyof typeof menuFilters)[]).map(id => <button key={id} type="button" aria-pressed={filter === id}
                onClick={() => setFilter(id)}>{menuFilters[id]} <span>{items.filter(item => matches(item, id)).length}</span></button>)}
            </div>}
            <ErrorText error={menu.error} />
            <ErrorText error={availability.error}/>
            {availability.isSuccess && <p className="success" role="status">Menu availability updated.</p>}
            {menu.isPending && <Empty>Loading menu…</Empty>}
            {menu.data && !shown.length && <Empty>{items.length ? "No dishes in this view." : "Add the first item to your menu."}</Empty>}
            {shown.length > 0 && <div className="rows">{shown.map((item) => (
              <article className={"availability-row" + (item.available ? "" : " is-unavailable")} key={item.id}>
                <MenuPhotoEditor item={item}/>
                <div className="item-details">
                  <strong>{item.name}</strong>
                  <MenuPrice item={item}/>
                  <MenuPriceEditor item={item}/>
                  <span className={item.available ? "badge green" : "badge unavailable"}>{item.available ? "Available" : "Unavailable"}</span>
                </div>
                <button type="button" className={item.available ? "secondary" : "success-action"} disabled={availability.isPending}
                  aria-label={(item.available ? "Mark unavailable: " : "Mark available: ") + item.name}
                  onClick={() => availability.mutate(item)}>
                  {item.available ? "Mark unavailable" : "Mark available"}
                </button>
              </article>
            ))}</div>}
          </div>
          <form className="form panel" onSubmit={submit}>
            <h2>Add a dish</h2>
            <label>
              Item name
              <input
                value={name}
                onChange={(event) => setName(event.target.value)}
                maxLength={100}
                required
              />
            </label>
            <label>
              Price (₹)
              <input
                type="number"
                inputMode="decimal"
                step=".01"
                min=".01"
                max="10000"
                value={price}
                onChange={(event) => setPrice(event.target.value)}
                required
              />
            </label>
            <button disabled={mutation.isPending}>{mutation.isPending ? "Adding…" : "Add menu item"}</button>
            <ErrorText error={mutation.error} />
            {mutation.isSuccess && (
              <p className="success" role="status">
                Menu item added.
              </p>
            )}
            <p className="fine-print">Add the photo from the dish's row once it is saved.</p>
          </form>
        </div>
      </section>}
      {section === "pickup" && <section className="page-section narrow" id="pickup">
        <PageHead title="Pickup location" subtitle="Riders collect orders here. Set it before you accept your first order."/>
        <div className="panel">
          <LocationForm
            label="Save pickup point"
            onSave={(value) =>
              api(
                "/api/restaurants/" + account!.id + "/location",
                json(value, "PUT"),
              )
            }
          />
        </div>
      </section>}
      {section === "promotions" && <RestaurantPromotions items={items}/>}
      <FloatingAssistant role="restaurant"/>
    </>
  );
}
