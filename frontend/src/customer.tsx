import { LiveMap } from "./liveMap";
import { FloatingAssistant } from "./assistant";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { MenuPhoto } from "./menuPhoto";
import { ReceiptPrinter } from "./receipt";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { MenuPrice } from "./menuPrice";
import { json, money, short, titleCase, type Item, type Order, type DeliveryRequest, type Deal } from "./api";
import {
  Empty,
  ErrorText,
  Metric,
  OrderList,
  Panel,
  StatusAction,
  useAction,
} from "./components";

type Restaurant = {
  id: string;
  name: string;
  pickup_ready: boolean;
  has_menu: boolean;
  featured_photo_url?: string | null;
};
type Tracking = {
  status: string;
  eta_minutes: number | null;
  eta_status: string;
  rider_location: { latitude: number; longitude: number } | null;
  pickup_location?: Tracking["rider_location"];
  delivery_location?: Tracking["rider_location"];
  delivery_request?: DeliveryRequest | null;
  observed_at: string;
};
function ConfirmReceipt({ orderId, deliveryRequest }: { orderId: string; deliveryRequest: DeliveryRequest }) {
  const { api } = useAuth();
  const confirm = useAction(() =>
    api("/api/orders/" + orderId + "/delivery-confirmation", json({ request_id: deliveryRequest.request_id })),
    [["orders"], ["tracking", orderId]],
  );
  return <div className="handoff-confirmation">
    <strong>Your rider has requested delivery confirmation.</strong>
    <small>Only confirm once you have received your food.</small>
    <button disabled={confirm.isPending || confirm.isSuccess} onClick={() => confirm.mutate(undefined)}>
      {confirm.isPending ? "Confirming…" : "Confirm receipt"}
    </button>
    <ErrorText error={confirm.error} />
  </div>;
}

function etaMessage(state: Tracking): string {
  if (state.status === "DELIVERED") return "Delivery complete";
  if (state.status === "CANCELLED") return "Order cancelled";
  if (state.eta_minutes !== null) return state.eta_status === "approximate" ? "Approximate arrival" : "Estimated arrival";
  if (state.status === "PLACED" || state.status === "ACCEPTED") return "Available once your order is ready";
  if (state.eta_status === "unassigned") return "Finding a rider";
  if (state.eta_status === "stale_rider_location") return "Waiting for a fresh location";
  return "An estimate is not available yet";
}

function TrackingPanel({
  order,
  onClose,
}: {
  order: Order;
  onClose: () => void;
}) {
  const { api, token } = useAuth();
  const result = useQuery({
    queryKey: ["tracking", order.id],
    queryFn: () => api<Tracking>("/api/orders/" + order.id + "/tracking"),
    refetchInterval: 15000,
  });
  const [live, setLive] = useState<Tracking | null>(null),
    [connection, setConnection] = useState("Connecting");
  const [answer, setAnswer] = useState("");
  const ask = useAction(async (question: string) => {
    const response = await api<{ answer: string }>(
      "/api/support/ask",
      json({ order_id: order.id, question }),
    );
    setAnswer(response.answer);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    async function connect() {
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      if (controller.signal.aborted) return;
      const attempt = new AbortController();
      const signal = AbortSignal.any([controller.signal, attempt.signal]);
      let timeout = setTimeout(() => attempt.abort(), 15000);
      try {
        const access = await token();
        if (signal.aborted) return;
        const response = await fetch("/api/orders/" + order.id + "/track", {
          headers: {
            Authorization: "Bearer " + access,
            Accept: "text/event-stream",
          },
          signal,
        });
        if (!response.ok || !response.body)
          throw new Error("Tracking unavailable");
        reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!signal.aborted) {
          const chunk = await reader.read();
          if (chunk.done) break;
          clearTimeout(timeout);
          timeout = setTimeout(() => attempt.abort(), 35000);
          buffer += decoder.decode(chunk.value, { stream: true });
          buffer = buffer.replaceAll("\r\n", "\n");
          if (buffer.length > 262144)
            throw new Error("Tracking event too large");
          let index: number;
          while ((index = buffer.indexOf("\n\n")) !== -1) {
            const event = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            const data = event
              .split("\n")
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trimStart())
              .join("\n");
            if (!data) continue;
            const next = JSON.parse(data);
            if (next.order_id !== order.id) continue;
            setLive(next);
            setConnection("Live");
            if (["DELIVERED", "CANCELLED"].includes(next.status)) {
              setConnection("Complete");
              return;
            }
          }
        }
      } catch {
        /* Authoritative snapshot polling remains active during reconnect. */
      } finally {
        clearTimeout(timeout);
        await reader?.cancel().catch(() => {});
      }
      if (!controller.signal.aborted) {
        setConnection("Reconnecting");
        reconnect = setTimeout(connect, 3000);
      }
    }
    void connect();
    return () => {
      controller.abort();
      clearTimeout(reconnect);
    };
  }, [order.id, token]);
  // During a stream interruption, a newer authenticated poll supersedes the
  // old SSE snapshot, including a handoff that has expired or completed.
  const state = !live || (result.data && result.data.observed_at > live.observed_at)
    ? result.data : live;
  return (
    <Panel
      title={"Track order " + short(order.id)}
      subtitle="Follow your order in real time"
    >
      <div className="buttons">
        <span
          className={
            "badge " +
            (["Live", "Complete"].includes(connection) ? "green" : "amber")
          }
        >
          {connection}
        </span>
        <button className="secondary" onClick={onClose}>
          Close tracking
        </button>
      </div>
      <ErrorText error={result.error} />
      {state ? (
        <>
          <div className="metrics">
            <Metric label="Status" value={titleCase(state.status)} />
            <Metric
              label="ETA"
              value={
                state.eta_minutes === null
                  ? "Unavailable"
                  : state.eta_minutes + " min"
              }
              detail={etaMessage(state)}
            />
          </div>
          <div className="tracking-card">
            <div className="location-dot" />
            <div>
              <b>Rider location</b>
              <p>
                {state.rider_location
                  ? "Rider location is updating live."
                  : ["DELIVERED", "CANCELLED"].includes(state.status)
                    ? "Location sharing for this order has ended."
                    : "Waiting for an assigned rider with a fresh location."}
              </p>
            </div>
          </div>
          {["READY", "PICKED_UP"].includes(state.status) && (state.rider_location || state.delivery_location) && (
            <LiveMap options={{
              origin: state.status === "READY" ? state.pickup_location : null,
              rider: state.rider_location,
              orders: state.delivery_location ? [{ id: order.id, dropoff: state.delivery_location, label: "Your address" }] : [],
            }} locationLabel={state.rider_location ? "Rider position from the latest confirmed GPS update." : "No fresh rider position."} />
          )}
          {state.status === "PICKED_UP" && state.delivery_request && (
            <ConfirmReceipt key={state.delivery_request.request_id} orderId={order.id} deliveryRequest={state.delivery_request} />
          )}
        </>
      ) : (
        <Empty>Loading tracking…</Empty>
      )}
      <div className="buttons">
        <button
          className="secondary"
          onClick={() => ask.mutate("Where is my order?")}
          disabled={ask.isPending}
        >
          Where is my order?
        </button>
        <button
          className="secondary"
          onClick={() => ask.mutate("Why is it late?")}
          disabled={ask.isPending}
        >
          Why is it late?
        </button>
      </div>
      <ErrorText error={ask.error} />
      {answer && (
        <p className="callout" role="status">
          {answer}
        </p>
      )}
    </Panel>
  );
}
function FeaturedDish({ items, onAdd }: { items: Item[]; onAdd: (id: string) => void }) {
  const [index, setIndex] = useState(0);
  const featured = items.filter(i => i.available && i.photo_url);
  const item = featured[index % Math.max(1,featured.length)];
  if (!item) return null;
  return <section className="featured-dish" aria-label="Featured menu photos">
    <div className="featured-copy"><h2>{item.name}</h2><MenuPrice item={item}/>
      <button className="featured-add" onClick={()=>onAdd(item.id)}>Add featured dish</button>
      {featured.length > 1 && <div className="carousel-controls">
        <button className="secondary" aria-label="Previous dish" onClick={() => setIndex((index + featured.length - 1) % featured.length)}>←</button>
        <span aria-live="polite">{index % featured.length + 1} / {featured.length}</span>
        <button className="secondary" aria-label="Next dish" onClick={() => setIndex((index + 1) % featured.length)}>→</button>
      </div>}
    </div>
    <MenuPhoto key={item.id} item={item} className="featured-photo"/>
  </section>;
}
export function Customer({ section }: { section: string }) {
  const { api, account } = useAuth();
  const client = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const receiptId = location.pathname.split("/")[3] ?? "";
  const [menuSearch, setMenuSearch] = useState("");
  const [chosenRestaurant, setRestaurant] = useState<Restaurant | null>(null),
    [cart, setCart] = useState<Record<string, number>>({});
  const [search, setSearch] = useState(""),
    [cursor, setCursor] = useState<string | null>(null),
    [selected, setSelected] = useState<Order | null>(null);
  const [lat, setLat] = useState(""),
    [lng, setLng] = useState(""),
    [notice, setNotice] = useState("");
  const idempotency = useRef<{ fingerprint: string; key: string } | null>(null);
  const restaurants = useQuery({
    queryKey: ["restaurants", cursor],
    refetchInterval: 15000,
    queryFn: () =>
      api<{ restaurants: Restaurant[]; next: string | null }>(
        "/api/portal/restaurants" + (cursor ? "?after=" + cursor : ""),
      ),
  });
  const routeRestaurant = new URLSearchParams(location.search).get("restaurant");
  const restaurantId = section === "menu" ? routeRestaurant ?? chosenRestaurant?.id : chosenRestaurant?.id;
  const detail = useQuery({
    queryKey: ["restaurant-detail", restaurantId],
    enabled: !!restaurantId,
    queryFn: () => api<Restaurant>("/api/portal/restaurants/" + restaurantId),
    refetchInterval: 15000,
  });
  const restaurant = detail.data ?? (chosenRestaurant?.id === restaurantId ? chosenRestaurant : null);
  useEffect(() => {
    if (detail.data && chosenRestaurant?.id !== detail.data.id) {
      setRestaurant(detail.data);
      setCart({});
    }
  }, [detail.data, chosenRestaurant?.id]);
  const menu = useQuery({
    queryKey: ["menu", restaurant?.id],
    queryFn: () =>
      api<{ items: Item[] }>("/api/restaurants/" + restaurant!.id + "/menu"),
    enabled: !!restaurant,
    refetchInterval: 15000,
  });
  const deals = useQuery({
    queryKey: ["deals",account!.id],
    enabled: section === "deals",
    queryFn: () => api<{ deals: Deal[] }>("/api/portal/deals"),
    refetchInterval: 15000,
  });
  const config = useQuery({
    queryKey: ["portal-config"],
    queryFn: () => api<{ mock_payments: boolean }>("/api/portal/config"),
  });
  const availableIds = new Set(menu.data?.items.filter(item => item.available).map(item => item.id));
  const blockedIds = menu.data
    ? Object.keys(cart).filter(id => cart[id] > 0 && !availableIds.has(id))
    : [];
  const cartQuantity = Object.values(cart).reduce((sum, quantity) => sum + quantity, 0);
  const total =
    menu.data?.items.reduce(
      (sum, item) => sum + (item.available ? (cart[item.id] ?? 0) * item.price_cents : 0),
      0,
    ) ?? 0;
  const savings = menu.data?.items.reduce((sum,item) => sum + (cart[item.id] ?? 0)*(item.promotion?.savings_cents ?? 0),0) ?? 0;
  const checkout = useAction(async () => {
    if (!restaurant || !restaurant.pickup_ready || detail.isError) throw new Error("This kitchen has not completed pickup setup.");
    if (!menu.data || menu.isError || blockedIds.length)
      throw new Error("Review your cart and remove unavailable items before checkout.");
    const body = {
      restaurant_id: restaurant.id,
      items: Object.entries(cart)
        .filter(([, quantity]) => quantity > 0)
        .map(([menu_item_id, quantity]) => ({ menu_item_id, quantity })),
      delivery_location: { latitude: Number(lat), longitude: Number(lng) },
    };
    const fingerprint = JSON.stringify(body);
    if (idempotency.current?.fingerprint !== fingerprint)
      idempotency.current = { fingerprint, key: crypto.randomUUID() };
    let order: { id: string; total: number };
    try {
      order = await api("/api/orders", {
        ...json(body),
        headers: { "Idempotency-Key": idempotency.current.key },
      });
    } catch (error) {
      // A basket can become stale between the last catalog poll and checkout.
      // Refresh both read models; keep the cart so the customer can review it.
      await Promise.all([
        client.invalidateQueries({ queryKey: ["menu", restaurant.id] }),
        client.invalidateQueries({ queryKey: ["deals"] }),
      ]);
      throw error;
    }
    idempotency.current = null;
    setCart({});
    setNotice(
      "Order " + short(order.id) + " placed at " + money(order.total) + ". Payment confirmation is required." +
      (order.total !== total ? " The price changed; review the final total before paying." : ""),
    );
    await client.invalidateQueries({ queryKey: ["orders"] });
    navigate("/customer/orders");
  });
  const pay = useAction((id: string) =>
    api("/api/portal/orders/" + id + "/mock-payment", json({})),
  );
  function choose(next: Restaurant) {
    if (restaurant?.id !== next.id) setCart({});
    setRestaurant(next);
    setNotice("");
    setMenuSearch("");
    navigate("/customer/menu?restaurant=" + next.id);
  }
  const visibleRestaurants = restaurants.data?.restaurants.filter(r => r.name.toLowerCase().includes(search.toLowerCase()));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (cartQuantity > 0 && !blockedIds.length) checkout.mutate(undefined);
  };
  return (
    <>
      {section === "explore" && <><div className="customer-hero">
        <div>
          <h1>
            What sounds good,
            <br />
            {account?.display_name.split(" ")[0]}?
          </h1>
          <p>
            Explore kitchens, build your order and follow it to your doorstep.
          </p>
        </div>

      </div>
      <Panel
        title="Explore restaurants" id="explore"
        subtitle="Approved kitchens on Tomato"
      >
        <label className="search">
          Filter this page
          <input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Find a kitchen"
          />
        </label>
        <ErrorText error={restaurants.error} />
        {restaurants.isPending && <Empty>Loading kitchens…</Empty>}
        <div className="restaurant-grid">
          {visibleRestaurants
            ?.map((r) => (
              <button
                key={r.id}
                className={
                  "restaurant-card " +
                  (r.id === restaurant?.id ? "selected" : "")
                }
                onClick={() => choose(r)}
                aria-pressed={r.id === restaurant?.id}
              >
                {r.featured_photo_url ? <img className="restaurant-photo" src={r.featured_photo_url} alt={"Menu dish from " + r.name} loading="lazy" decoding="async"/> :
                <span className="restaurant-letter">{r.name.slice(0, 1).toUpperCase()}</span>}
                <div>
                  <strong>{r.name}</strong>
                  <small>{!r.pickup_ready ? "Completing pickup setup" : r.has_menu ? "View menu" : "No items available"}</small>
                </div>

              </button>
            ))}
        </div>
        {visibleRestaurants?.length === 0 && <Empty>{search ? "No kitchens match your search on this page." : "No approved kitchens are available yet."}</Empty>}
        <div className="buttons">
          <button
            className="secondary"
            disabled={!cursor}
            onClick={() => setCursor(null)}
          >
            First page
          </button>
          <button
            className="secondary"
            disabled={!restaurants.data?.next}
            onClick={() => setCursor(restaurants.data!.next)}
          >
            Next page
          </button>
        </div>
      </Panel></>}
      {section === "deals" && <Panel title="Available deals" id="deals" subtitle="Live discounts at kitchens taking orders">
        <ErrorText error={deals.error}/>
        {deals.isPending && <Empty>Finding deals…</Empty>}
        {deals.data?.deals.length === 0 && <Empty>No active discounts right now.</Empty>}
        <div className="restaurant-grid">
          {deals.data?.deals.map(deal => <article className="deal-card" key={deal.id}>
            <MenuPhoto item={deal}/><div><strong>{deal.name}</strong><small>{deal.restaurant_name}</small><MenuPrice item={deal}/></div>
            <button className="secondary" aria-label={"View "+deal.name+" deal"} onClick={() => choose({
              id:deal.restaurant_id,name:deal.restaurant_name,pickup_ready:true,has_menu:true,
            })}>View menu</button>
          </article>)}
        </div>
      </Panel>}
      {section === "menu" && <ErrorText error={detail.error}/>}
      {section === "menu" && !restaurant && <Empty>Choose a kitchen to view its menu. <Link className="text-link" to="/customer">Explore kitchens</Link></Empty>}
      {section === "menu" && restaurant && <>
          <div className="menu-toolbar"><Link className="text-link" to="/customer">← Explore kitchens</Link><Link className="button-link" to="/customer/cart">Cart · {cartQuantity}</Link></div>
          <FeaturedDish key={restaurant.id} items={menu.data?.items ?? []} onAdd={id => setCart(current => ({...current,[id]:Math.min(100,(current[id]??0)+1)}))}/>
          <Panel title={restaurant.name + " menu"}>
            <label className="search">Find a dish<input value={menuSearch} onChange={e=>setMenuSearch(e.target.value)} placeholder="Search menu"/></label>
            {(!restaurant.pickup_ready) && <p className="callout">This kitchen is not taking orders yet. Check back once its pickup location is ready.</p>}
            <ErrorText error={menu.error} />
            {menu.isPending && <Empty>Loading menu…</Empty>}
            {menu.data?.items.length === 0 && (
              <Empty>No active menu items.</Empty>
            )}
            {menu.data?.items.filter(item=>item.name.toLowerCase().includes(menuSearch.toLowerCase())).map((item) => (
              <div className="menu-row dish-row" key={item.id}>
                <MenuPhoto item={item}/><div>
                  <b>{item.name}</b>
                  <MenuPrice item={item}/>
                  {!item.available && <span className="badge unavailable">Unavailable</span>}
                </div>
                <div className="quantity">
                  <button
                    className="secondary"
                    aria-label={"Remove " + item.name}
                    disabled={!cart[item.id]}
                    onClick={() =>
                      setCart((current) => ({
                        ...current,
                        [item.id]: Math.max(0, (current[item.id] ?? 0) - 1),
                      }))
                    }
                  >
                    −
                  </button>
                  <span>{cart[item.id] ?? 0}</span>
                  <button
                    aria-label={"Add " + item.name}
                    disabled={!item.available}
                    onClick={() =>
                      setCart((current) => ({
                        ...current,
                        [item.id]: Math.min(100, (current[item.id] ?? 0) + 1),
                      }))
                    }
                  >
                    +
                  </button>
                </div>
              </div>
            ))}
          </Panel>
          {cartQuantity > 0 && <Link className="cart-ribbon" to="/customer/cart"><span>{cartQuantity} {cartQuantity === 1 ? "item" : "items"} · {money(total)}</span><strong>View cart →</strong></Link>}
      </>}
      {section === "cart" && !restaurant && <Empty>Your cart is empty. <Link className="text-link" to="/customer">Explore kitchens</Link></Empty>}
      {section === "cart" && restaurant && <Panel
            title="Your cart"
            subtitle="Prices confirmed by the backend at checkout"
          >
            <form className="form" onSubmit={submit}>
              <Link className="text-link" to={"/customer/menu?restaurant=" + restaurant.id}>← Continue shopping</Link>
              {menu.data?.items.filter(i => cart[i.id] > 0).map(item => <div className="cart-line" key={item.id}>
                <span><strong>{item.name}</strong><small>{cart[item.id]} × {money(item.price_cents)}</small></span>
                <button type="button" className="secondary" aria-label={"Remove one " + item.name} onClick={() => setCart(current => ({...current,[item.id]:Math.max(0,(current[item.id]??0)-1)}))}>−</button>
              </div>)}
              <div className="total">
                <span>Quantity</span>
                <strong>{cartQuantity} {cartQuantity === 1 ? "item" : "items"}</strong>
              </div>
              {blockedIds.length > 0 && <div className="callout" role="status">
                <p>Some items in your cart are unavailable. Remove them before placing an order. The total below excludes them.</p>
                <button type="button" className="secondary" onClick={() => setCart(current =>
                  Object.fromEntries(Object.entries(current).filter(([id]) => !blockedIds.includes(id)))
                )}>Remove unavailable items</button>
              </div>}
              <div className="total">
                <span>Estimated total</span>
                <strong>{money(total)}</strong>
              </div>
              {savings > 0 && <p className="success">Estimated savings: {money(savings)}</p>}
              <div className="two">
                <label>
                  Delivery latitude
                  <input
                    type="number"
                    step="any"
                    min="-85"
                    max="85"
                    required
                    value={lat}
                    onChange={(event) => setLat(event.target.value)}
                  />
                </label>
                <label>
                  Delivery longitude
                  <input
                    type="number"
                    step="any"
                    min="-180"
                    max="180"
                    required
                    value={lng}
                    onChange={(event) => setLng(event.target.value)}
                  />
                </label>
              </div>
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  navigator.geolocation?.getCurrentPosition(
                    (p) => {
                      setLat(String(p.coords.latitude));
                      setLng(String(p.coords.longitude));
                    },
                    () =>
                      setNotice(
                        "Location unavailable; enter coordinates manually.",
                      ),
                    { timeout: 10000 },
                  )
                }
              >
                Use my location
              </button>
              <button
                disabled={
                  !restaurant.pickup_ready || detail.isError || !menu.data || menu.isError || cartQuantity === 0 || blockedIds.length > 0 || checkout.isPending
                }
              >
                Place order
              </button>
              <ErrorText error={checkout.error} />
            </form>
          </Panel>}
      {notice && (
        <p role="status" className="callout">
          {notice}
        </p>
      )}
      {(section === "cart" || section === "orders") && (config.data?.mock_payments ? (
        <p className="callout">
          Evaluation checkout uses mock payments only. No money is charged.
        </p>
      ) : (
        <p className="callout">
          A real checkout provider has not been configured. New orders remain
          unpaid until a valid signed payment arrives.
        </p>
      ))}
      {(section === "orders" || section === "support") && <Panel
        title={section === "support" ? "Order support" : "Your orders"} id="orders"
        subtitle="Status and payment confirmations from the API"
      >
        <ErrorText error={pay.error} />
        <OrderList
          onSelect={setSelected}
          action={(order) => (
            <>
              {section === "orders" && order.payment_status === "SUCCEEDED" && <Link className="button-link secondary-link" to={"/customer/receipt/" + order.id}>Receipt</Link>}
              {section === "orders" && config.data?.mock_payments &&
                order.status === "PLACED" &&
                order.payment_status !== "SUCCEEDED" && (
                  <button
                    disabled={pay.isPending}
                    onClick={() => pay.mutate(order.id)}
                  >
                    Mock pay
                  </button>
                )}
              {section === "orders" && order.status === "PLACED" && (
                <StatusAction order={order} status="CANCELLED" label="Cancel" />
              )}
              {order.status === "PICKED_UP" && order.delivery_request && selected?.id !== order.id && (
                <ConfirmReceipt key={order.delivery_request.request_id} orderId={order.id} deliveryRequest={order.delivery_request} />
              )}
            </>
          )}
        />
      </Panel>}
      {(section === "orders" || section === "support") && selected && (
        <TrackingPanel
          key={selected.id}
          order={selected}
          onClose={() => setSelected(null)}
        />
      )}
      {section === "receipt" && <ReceiptPrinter id={receiptId}/>}
      <FloatingAssistant role="customer" order={selected} clearOrder={() => setSelected(null)} aboveCart={section === "menu" && cartQuantity > 0}/>
    </>
  );
}
