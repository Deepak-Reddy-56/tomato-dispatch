import { FloatingAssistant } from "./assistant";
import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { json, type Item } from "./api";
import { useAuth } from "./auth";
import { MenuPhotoEditor } from "./menuPhoto";
import { MenuPrice } from "./menuPrice";
import { RestaurantPromotions } from "./restaurantPromotions";
import { RestaurantAnalytics } from "./restaurantAnalytics";
import {
  Empty,
  ErrorText,
  LocationForm,
  OrderList,
  Panel,
  StatusAction,
  useAction,
} from "./components";

export function Restaurant({ section }: { section: string }) {
  const { api, account } = useAuth();
  const menu = useQuery({
    queryKey: ["menu", account?.id],
    refetchInterval: 15000,
    queryFn: () =>
      api<{ items: Item[] }>("/api/restaurants/" + account!.id + "/menu"),
  });
  const [name, setName] = useState(""),
    [price, setPrice] = useState("");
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
  return (
    <>
      {section === "orders" && <Panel
        title="Kitchen orders" id="orders"
        subtitle="Orders update automatically. Accept only paid orders, then mark them ready."
      >
        <OrderList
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
                <StatusAction order={order} status="READY" label="Mark ready" />
              )}
              {["PLACED", "ACCEPTED", "READY"].includes(order.status) && (
                <StatusAction order={order} status="CANCELLED" label="Cancel" />
              )}
            </>
          )}
        />
      </Panel>}
      {section === "analytics" && <RestaurantAnalytics/>}
      {section === "menu" && <Panel title="Menu items" id="menu" subtitle="Manage your menu and pause ordering when an item is sold out or not prepared.">
          <ErrorText error={menu.error} />
          {menu.isPending && <Empty>Loading menu…</Empty>}
          {menu.data?.items.length === 0 && (
            <Empty>Add the first item to your menu.</Empty>
          )}
          {menu.data?.items.map((item) => (
            <div className="menu-row availability-row" key={item.id}>
              <MenuPhotoEditor item={item}/>
              <div className="item-details">
                <strong>{item.name}</strong>
                <MenuPrice item={item}/>
                <span className={item.available ? "badge green" : "badge unavailable"}>{item.available ? "Available" : "Unavailable"}</span>
              </div>
              <button type="button" className="secondary" disabled={availability.isPending}
                aria-label={(item.available ? "Mark unavailable: " : "Mark available: ") + item.name}
                onClick={() => availability.mutate(item)}>
                {item.available ? "Mark unavailable" : "Mark available"}
              </button>
            </div>
          ))}
          <ErrorText error={availability.error}/>
          {availability.isSuccess && <p className="success" role="status">Menu availability updated.</p>}
          <form className="form" onSubmit={submit}>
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
                step=".01"
                min=".01"
                max="10000"
                value={price}
                onChange={(event) => setPrice(event.target.value)}
                required
              />
            </label>
            <button disabled={mutation.isPending}>Add menu item</button>
            <ErrorText error={mutation.error} />
            {mutation.isSuccess && (
              <p className="success" role="status">
                Menu item added.
              </p>
            )}
          </form>
        </Panel>}
        {section === "pickup" && <Panel
          title="Manage pickup point" id="pickup"
          subtitle="Set the actual pickup point before accepting orders"
        >
          <LocationForm
            label="Save pickup point"
            onSave={(value) =>
              api(
                "/api/restaurants/" + account!.id + "/location",
                json(value, "PUT"),
              )
            }
          />
        </Panel>}
      {section === "promotions" && <RestaurantPromotions items={menu.data?.items ?? []}/>}
      <FloatingAssistant role="restaurant"/>
    </>
  );
}
