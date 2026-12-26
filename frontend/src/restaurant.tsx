import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { json, type Item } from "./api";
import { useAuth } from "./auth";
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

export function Restaurant() {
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
  function submit(event: FormEvent) {
    event.preventDefault();
    mutation.mutate(undefined);
  }
  return (
    <>
      <Panel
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
      </Panel>
      <RestaurantAnalytics/>
      <div className="split">
        <Panel title="Menu" id="menu" subtitle="Active items available to customers">
          <ErrorText error={menu.error} />
          {menu.isPending && <Empty>Loading menu…</Empty>}
          {menu.data?.items.length === 0 && (
            <Empty>Add the first item to your menu.</Empty>
          )}
          {menu.data?.items.map((item) => (
            <div className="menu-row" key={item.id}>
              <strong>{item.name}</strong>
              <MenuPrice item={item}/>
            </div>
          ))}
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
              Price (units)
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
        </Panel>
        <Panel
          title="Pickup location" id="pickup"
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
        </Panel>
      </div>
      <RestaurantPromotions items={menu.data?.items ?? []}/>
    </>
  );
}
