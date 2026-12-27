import { LiveMap } from "./liveMap";
import { FloatingAssistant } from "./assistant";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate, useLocation, Link } from "react-router-dom";
import { DishOrbit } from "./dishOrbit";
import { MenuPhoto } from "./menuPhoto";
import { ReceiptPrinter } from "./receipt";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import { MenuPrice } from "./menuPrice";
import { json, money, short, titleCase, type Item, type Order, type DeliveryRequest, type Deal } from "./api";
import { NavIcon } from "./navigation";
import { Empty, ErrorText, OrderList, PageHead, Stepper, StatusAction, useAction, type ViewProps } from "./components";

type Restaurant = {
  id: string;
  name: string;
  pickup_ready: boolean;
  has_menu: boolean;
  featured_photo_url?: string | null;
};
type Tracking = {
  status: string;
  payment_status?: string;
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

// Readable wording for the tracking API's eta_status codes.
const etaReasons: Record<string, string> = {
  unassigned: "Finding a rider",
  stale_rider_location: "Waiting for a fresh rider location",
  missing_delivery_location: "This order has no delivery location",
  missing_pickup_location: "The kitchen has not set its pickup point",
  no_route: "No route found to your address",
  routing_unavailable: "Route estimates are unavailable right now",
  routing_not_configured: "Route estimates are not available",
};
function etaMessage(state: Tracking): string {
  if (state.status === "DELIVERED") return "Delivery complete";
  if (state.status === "CANCELLED") return "Order cancelled";
  if (state.eta_minutes !== null) return state.eta_status === "approximate" ? "Approximate arrival" : "Estimated arrival";
  if (state.status === "PLACED" || state.status === "ACCEPTED") return "Available once your order is ready";
  return etaReasons[state.eta_status] ?? "An estimate is not available yet";
}
function headline(state: Tracking): string {
  switch (state.status) {
    case "PLACED": return state.payment_status && state.payment_status !== "SUCCEEDED" ? "Waiting for payment" : "Waiting for the kitchen to accept";
    case "ACCEPTED": return "The kitchen has accepted your order";
    case "READY": return state.eta_status === "unassigned" ? "Ready, finding a rider" : "Ready for pickup";
    case "PICKED_UP": return "On the way to you";
    default: return titleCase(state.status);
  }
}
const lifecycle = [["PLACED", "Placed"], ["ACCEPTED", "Accepted"], ["READY", "Ready"], ["PICKED_UP", "Picked up"], ["DELIVERED", "Delivered"]];
function OrderProgress({ status }: { status: string }) {
  const current = lifecycle.findIndex(([id]) => id === status);
  if (current < 0) return null;
  return <ol className="lifecycle" aria-label="Order progress">
    {lifecycle.map(([id, label], index) => <li key={id} className={index < current || status === "DELIVERED" ? "done" : index === current ? "current" : ""}
      aria-current={index === current ? "step" : undefined}>
      <span className="lifecycle-dot">{(index < current || status === "DELIVERED") && <NavIcon name="check" size={13}/>}</span>{label}
    </li>)}
  </ol>;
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
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.scrollIntoView({ block: "start" });
    panel.current?.focus({ preventScroll: true });
  }, []);
  const showMap = !!state && ["READY", "PICKED_UP"].includes(state.status) && !!(state.rider_location || state.delivery_location);
  return (
    <section className={"tracking" + (showMap ? " has-map" : "")} ref={panel} tabIndex={-1} aria-label="Order tracking">
      <header className="tracking-head">
        <h2>Track order {short(order.id)}</h2>
        <span className={"badge " + (["Live", "Complete"].includes(connection) ? "green" : "amber")}>{connection}</span>
        <button className="secondary" onClick={onClose}>Close tracking</button>
      </header>
      <ErrorText error={result.error} />
      {state ? <>
        {showMap && <LiveMap options={{
          origin: state.status === "READY" ? state.pickup_location : null,
          rider: state.rider_location,
          orders: state.delivery_location ? [{ id: order.id, dropoff: state.delivery_location, label: "Your address" }] : [],
        }} locationLabel={state.rider_location ? "Rider position from the latest confirmed GPS update." : "No fresh rider position."} />}
        <div className="tracking-info">
          <div className="tracking-now">
            <div><small>{order.restaurant_name}</small><strong>{headline(state)}</strong></div>
            <div className="tracking-eta">
              {state.eta_minutes !== null && <strong>{state.eta_minutes} min</strong>}
              <small>{etaMessage(state)}</small>
            </div>
          </div>
          <OrderProgress status={state.status} />
          {state.status === "PICKED_UP" && state.delivery_request && (
            <ConfirmReceipt key={state.delivery_request.request_id} orderId={order.id} deliveryRequest={state.delivery_request} />
          )}
          <p className="tracking-note">
            {state.rider_location
              ? "Rider location is updating live."
              : ["DELIVERED", "CANCELLED"].includes(state.status)
                ? "Location sharing for this order has ended."
                : "The map follows your rider once one is assigned and sharing a fresh location."}
          </p>
          <div className="buttons">
            <button className="secondary" onClick={() => ask.mutate("Where is my order?")} disabled={ask.isPending}>Where is my order?</button>
            <button className="secondary" onClick={() => ask.mutate("Why is it late?")} disabled={ask.isPending}>Why is it late?</button>
          </div>
          <ErrorText error={ask.error} />
          {answer && <p className="callout" role="status">{answer}</p>}
        </div>
      </> : <Empty>Loading tracking…</Empty>}
    </section>
  );
}
/**
 * Slides are keyed by an unbounded position, so each dish keeps its element
 * while CSS transitions carry it left or right. Reversing mid-move is smooth.
 */
export function Customer({ section, onBadge }: ViewProps) {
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
  useEffect(() => { onBadge("cart", cartQuantity); }, [cartQuantity, onBadge]);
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
  const changeQuantity = (id: string, step: 1 | -1) => setCart(current =>
    ({ ...current, [id]: Math.min(100, Math.max(0, (current[id] ?? 0) + step)) }));
  const dishes = menu.data?.items.filter(item => item.name.toLowerCase().includes(menuSearch.toLowerCase()));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (cartQuantity > 0 && !blockedIds.length) checkout.mutate(undefined);
  };
  const mockPayments = config.data?.mock_payments;
  const paymentNote = <p className="fine-print">{mockPayments
    ? "Evaluation checkout uses mock payments only. No money is charged."
    : "A real checkout provider has not been configured. New orders remain unpaid until a valid signed payment arrives."}</p>;
  return (
    <>
      {section === "explore" && <>
        <section className="hero">
          <div className="hero-photo" aria-hidden="true" />
          <div className="hero-copy">
            <h1>What sounds good, {account?.display_name.split(" ")[0]}?</h1>
            <label className="hero-search">
              <span className="sr-only">Search kitchens on this page</span>
              <NavIcon name="search"/>
              <input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search kitchens"/>
            </label>
          </div>
        </section>
        <section className="page-section" id="explore">
          <header className="section-head"><h2>{search ? "Matching kitchens" : "Kitchens on Tomato"}</h2></header>
          <ErrorText error={restaurants.error} />
          {restaurants.isPending && <Empty>Loading kitchens…</Empty>}
          <div className="kitchen-grid">
            {visibleRestaurants?.map((r) => (
              <button
                key={r.id}
                className={"kitchen-card" + (r.pickup_ready && r.has_menu ? "" : " is-closed")}
                onClick={() => choose(r)}
                aria-pressed={r.id === restaurant?.id}
              >
                <span className="kitchen-photo">
                  {r.featured_photo_url ? <img src={r.featured_photo_url} alt={"Menu dish from " + r.name} loading="lazy" decoding="async"/> :
                    <span className="kitchen-letter" aria-hidden="true">{r.name.slice(0, 1).toUpperCase()}</span>}
                </span>
                <span className="kitchen-text">
                  <strong>{r.name}</strong>
                  <small>{!r.pickup_ready ? "Not taking orders yet" : r.has_menu ? "View menu" : "No items available"}</small>
                </span>
              </button>
            ))}
          </div>
          {visibleRestaurants?.length === 0 && <Empty>{search ? "No kitchens match your search on this page." : "No approved kitchens are available yet."}</Empty>}
          {(cursor || restaurants.data?.next) && <div className="buttons">
            <button className="secondary" disabled={!cursor} onClick={() => setCursor(null)}>First page</button>
            <button className="secondary" disabled={!restaurants.data?.next} onClick={() => setCursor(restaurants.data!.next)}>Next page</button>
          </div>}
        </section>
      </>}
      {section === "deals" && <section className="page-section" id="deals">
        <PageHead title="Deals" subtitle="Live discounts at kitchens taking orders"/>
        <ErrorText error={deals.error}/>
        {deals.isPending && <Empty>Finding deals…</Empty>}
        {deals.data?.deals.length === 0 && <Empty>No active discounts right now.</Empty>}
        <div className="kitchen-grid">
          {deals.data?.deals.map(deal => <article className="deal-card" key={deal.id}>
            <MenuPhoto item={deal}/><div><strong>{deal.name}</strong><small>{deal.restaurant_name}</small><MenuPrice item={deal}/></div>
            <button className="secondary" aria-label={"View "+deal.name+" deal"} onClick={() => choose({
              id:deal.restaurant_id,name:deal.restaurant_name,pickup_ready:true,has_menu:true,
            })}>View menu</button>
          </article>)}
        </div>
      </section>}
      {section === "menu" && <ErrorText error={detail.error}/>}
      {section === "menu" && !restaurant && <Empty>Choose a kitchen to view its menu. <Link className="text-link" to="/customer">Explore kitchens</Link></Empty>}
      {section === "menu" && restaurant && <>
        <div className="menu-head">
          <Link className="back-link" to="/customer"><NavIcon name="back" size={18}/>Explore kitchens</Link>
          <h1>{restaurant.name}</h1>
          <label className="search-field">
            <span className="sr-only">Find a dish</span><NavIcon name="search" size={19}/>
            <input type="search" value={menuSearch} onChange={e=>setMenuSearch(e.target.value)} placeholder="Search menu"/>
          </label>
        </div>
        {!restaurant.pickup_ready && <p className="callout">This kitchen is not taking orders yet. Check back once its pickup location is ready.</p>}
        {!menuSearch && <DishOrbit key={restaurant.id} items={menu.data?.items ?? []} cart={cart} onAdd={id => changeQuantity(id, 1)}/>}
        <section className="page-section">
          <h2>{menuSearch ? "Matching dishes" : "Full menu"}</h2>
          <ErrorText error={menu.error} />
          {menu.isPending && <Empty>Loading menu…</Empty>}
          {menu.data?.items.length === 0 && <Empty>No active menu items.</Empty>}
          {!!menu.data?.items.length && !dishes?.length && <Empty>No dishes match your search.</Empty>}
          <div className="dish-grid">
            {dishes?.map((item) => (
              <article className={"dish" + (item.available ? "" : " is-unavailable")} key={item.id}>
                <MenuPhoto item={item}/>
                <div className="dish-text">
                  <h3>{item.name}</h3>
                  <MenuPrice item={item}/>
                  {!item.available && <span className="badge unavailable">Unavailable</span>}
                </div>
                <Stepper name={item.name} quantity={cart[item.id] ?? 0} disabled={!item.available} onChange={step => changeQuantity(item.id, step)}/>
              </article>
            ))}
          </div>
        </section>
        {cartQuantity > 0 && <Link className="cart-ribbon" to="/customer/cart"><span>{cartQuantity} {cartQuantity === 1 ? "item" : "items"} · {money(total)}</span><strong>View cart<NavIcon name="next" size={18}/></strong></Link>}
      </>}
      {section === "cart" && <PageHead title="Your cart" subtitle={restaurant && cartQuantity > 0 ? "From " + restaurant.name : undefined}/>}
      {section === "cart" && !restaurant && <Empty>Your cart is empty. <Link className="text-link" to="/customer">Explore kitchens</Link></Empty>}
      {section === "cart" && restaurant && <form className="checkout" onSubmit={submit}>
        <section className="cart-items">
          {menu.data?.items.filter(i => cart[i.id] > 0).map(item => <div className={"cart-line" + (item.available ? "" : " is-unavailable")} key={item.id}>
            <MenuPhoto item={item}/>
            <span className="cart-name"><strong>{item.name}</strong><small>{item.available ? money(item.price_cents) + " each" : "Unavailable"}</small></span>
            <Stepper name={item.name} quantity={cart[item.id]} disabled={!item.available} onChange={step => changeQuantity(item.id, step)}
              addLabel="Add one " removeLabel="Remove one "/>
            <strong className="amount">{item.available ? money(cart[item.id] * item.price_cents) : "—"}</strong>
          </div>)}
          {cartQuantity === 0 && <Empty>Nothing in your cart yet.</Empty>}
          {blockedIds.length > 0 && <div className="callout" role="status">
            <p>Some items in your cart are unavailable. Remove them before placing an order. The total excludes them.</p>
            <button type="button" className="secondary" onClick={() => setCart(current =>
              Object.fromEntries(Object.entries(current).filter(([id]) => !blockedIds.includes(id)))
            )}>Remove unavailable items</button>
          </div>}
          <Link className="back-link" to={"/customer/menu?restaurant=" + restaurant.id}><NavIcon name="back" size={18}/>Continue shopping</Link>
        </section>
        <section className="panel order-summary">
          <h2>Deliver to</h2>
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
            <NavIcon name="locate" size={17}/>Use my location
          </button>
          <div className="form two">
            <label>
              Delivery latitude
              <input type="number" step="any" min="-85" max="85" required value={lat} onChange={(event) => setLat(event.target.value)}/>
            </label>
            <label>
              Delivery longitude
              <input type="number" step="any" min="-180" max="180" required value={lng} onChange={(event) => setLng(event.target.value)}/>
            </label>
          </div>
          <dl className="bill">
            <div><dt>Quantity</dt><dd>{cartQuantity} {cartQuantity === 1 ? "item" : "items"}</dd></div>
            {savings > 0 && <>
              <div><dt>Menu price</dt><dd>{money(total + savings)}</dd></div>
              <div className="bill-saving"><dt>Discount</dt><dd>−{money(savings)}</dd></div>
            </>}
            <div className="bill-total"><dt>Estimated total</dt><dd>{money(total)}</dd></div>
          </dl>
          <button
            className="primary"
            disabled={
              !restaurant.pickup_ready || detail.isError || !menu.data || menu.isError || cartQuantity === 0 || blockedIds.length > 0 || checkout.isPending
            }
          >
            {checkout.isPending ? "Placing order…" : "Place order"}
          </button>
          <ErrorText error={checkout.error} />
          <p className="fine-print">The final price is confirmed when you place the order.</p>
          {paymentNote}
        </section>
      </form>}
      {(section === "orders" || section === "support") && <PageHead
        title={section === "support" ? "Order support" : "Your orders"}
        subtitle={section === "support" ? "Open an order to track it or ask about a delay." : undefined}/>}
      {notice && (
        <p role="status" className="callout">
          {notice}
        </p>
      )}
      {(section === "orders" || section === "support") && selected && (
        <TrackingPanel
          key={selected.id}
          order={selected}
          onClose={() => setSelected(null)}
        />
      )}
      {(section === "orders" || section === "support") && <section className="page-section" id="orders">
        <ErrorText error={pay.error} />
        <OrderList
          onSelect={setSelected}
          empty="Your orders will appear here."
          action={(order) => (
            <>
              {section === "orders" && order.payment_status === "SUCCEEDED" && <Link className="button-link secondary-link" to={"/customer/receipt/" + order.id}>Receipt</Link>}
              {section === "orders" && mockPayments &&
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
                <StatusAction order={order} status="CANCELLED" label="Cancel" className="danger" />
              )}
              {order.status === "PICKED_UP" && order.delivery_request && selected?.id !== order.id && (
                <ConfirmReceipt key={order.delivery_request.request_id} orderId={order.id} deliveryRequest={order.delivery_request} />
              )}
            </>
          )}
        />
        {section === "orders" && paymentNote}
      </section>}
      {section === "receipt" && <ReceiptPrinter id={receiptId}/>}
      <FloatingAssistant role="customer" order={selected} clearOrder={() => setSelected(null)} aboveCart={section === "menu" && cartQuantity > 0} atCheckout={section === "cart"}/>
    </>
  );
}
