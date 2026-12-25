import { createClient, HttpError, isTerminal, percentile95, signMockPayment, sleep, streamOrder } from "./client.js";
import { drawRoute } from "./route-map.js";

const $ = id => document.getElementById(id);
const stages = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
const stageLabels = ["Placed", "Accepted", "Ready", "Picked up", "Delivered"];
const phaseLabels = ["Not started", "Orders created", "Ready", "Assigned", "Complete"];
const center = { latitude: 12.93, longitude: 77.65 };
let session = null, phase = 0, running = false, creating = false, asking = false;
let heartbeat, offerPoll, healthPoll, heartbeatBusy = false, offersBusy = false, healthBusy = false;
let controllers = [], plan = null, pendingOffers = [], riderPoint = null, lastPing = null;
const snapshots = new Map(), streams = new Map(), acceptedTimes = new Map();
let events = [], requestTimes = [], requestCount = 0, requestErrors = 0;

const api = createClient(({ elapsed, success }) => {
  requestCount++;
  if (!success) requestErrors++;
  requestTimes.push(elapsed);
  if (requestTimes.length > 200) requestTimes.shift();
  renderDiagnostics();
});

function el(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

function short(id) { return id?.slice(0, 8) ?? "—"; }
function orderName(id) {
  const index = session?.orders.findIndex(o => o.id === id) ?? -1;
  return index < 0 ? short(id) : `Order ${index + 1}`;
}
function setPill(id, text, state = "") {
  $(id).textContent = text;
  $(id).className = `pill ${state}`.trim();
}
function notice(message, error = false) {
  $("notice").textContent = message;
  $("notice").classList.toggle("error", error);
  $("notice").classList.toggle("busy", running && !error);
}
function log(message) {
  events.unshift({ message, time: new Date() });
  if (events.length > 24) events.pop();
  renderActivity();
}
function renderActivity() {
  const list = $("activity");
  list.replaceChildren();
  if (!events.length) list.append(el("li", "Session events will appear here.", "empty"));
  for (const { message, time } of events) {
    const item = el("li");
    const stamp = el("time", time.toLocaleTimeString([], { hour12: false }));
    stamp.dateTime = time.toISOString();
    item.append(el("span", message), stamp);
    list.append(item);
  }
}
function renderDiagnostics() {
  $("request-count").textContent = requestCount;
  $("request-errors").textContent = requestErrors;
  const p95 = percentile95(requestTimes);
  $("request-p95").textContent = p95 === null ? "—" : `${Math.round(p95)} ms`;
  $("last-ping").textContent = lastPing ? lastPing.toLocaleTimeString([], { hour12: false }) : "—";
}

function controlState() {
  $("start").disabled = running || asking || (phase > 0 && phase < 4);
  $("start").textContent = phase === 4 ? "Create new orders" : "Create orders";
  $("run").disabled = running || asking;
  $("run").textContent = running ? "Demo running…" : phase > 0 && phase < 4 ? "Resume demo →" : "Run demo →";
  [["prepare", 1], ["accept", 2], ["drive", 3]].forEach(([id, step]) => {
    const button = $(id);
    button.disabled = running || asking || phase !== step;
    button.classList.toggle("complete", phase > step);
    button.querySelector("[data-step-state]").textContent = phase > step ? "✓" : "→";
  });
  for (const id of ["where", "late", "support-order"]) $(id).disabled = asking || creating || !session?.orders.length;
  setPill("phase-badge", phaseLabels[phase], phase === 4 ? "" : "neutral");
  $("orders").setAttribute("aria-busy", String(creating));
}
async function action(task) {
  if (running || asking) return;
  running = true; controlState();
  try { await task(); }
  catch (error) {
    notice(error instanceof Error ? error.message : "Request failed", true);
    log("Action failed. Refer to the status message and retry.");
  } finally {
    running = false; creating = false; controlState(); render();
  }
}

function renderOrder(order) {
  const snapshot = snapshots.get(order.id);
  const state = snapshot?.status ?? order.status;
  const paid = snapshot?.payment_status === "SUCCEEDED";
  const card = el("article", undefined, "order");
  const heading = el("div", undefined, "order-header");
  const identity = el("div");
  identity.append(el("b", orderName(order.id)), el("span", short(order.id), "order-id"));
  const badge = el("span", stageLabels[stages.indexOf(state)] ?? state, `order-status ${state === "CANCELLED" ? "cancelled" : state === "PLACED" ? "pending" : ""}`);
  heading.append(identity, badge);
  const details = el("div", undefined, "order-detail");
  details.append(el("span", paid ? "Payment confirmed" : "Payment pending"),
    el("span", `${order.total} cents`),
    el("strong", Number.isFinite(snapshot?.eta_minutes) ? `ETA ${snapshot.eta_minutes} min · ${snapshot.eta_status}` : state === "DELIVERED" ? "Delivered" : "ETA unavailable"));
  const timeline = el("ol", undefined, "timeline");
  timeline.setAttribute("aria-label", `Lifecycle for ${orderName(order.id)}`);
  const current = stages.indexOf(state);
  stages.forEach((stage, index) => {
    const item = el("li", stageLabels[index], current >= index ? "done" : "");
    if (stage === state) {
      item.classList.add("current");
      item.setAttribute("aria-current", "step");
    }
    timeline.append(item);
  });
  card.append(heading, details, timeline);
  return card;
}
function renderOrders() {
  const list = $("orders");
  list.replaceChildren();
  const orders = session?.orders ?? [];
  $("order-count").textContent = `${orders.length} order${orders.length === 1 ? "" : "s"}`;
  for (const order of orders) list.append(renderOrder(order));
  if (creating) {
    for (let i = orders.length; i < 2; i++) {
      const box = el("div", undefined, "order loading-order");
      box.setAttribute("aria-hidden", "true");
      for (const cls of ["skeleton short", "skeleton long", "skeleton"]) box.append(el("i", undefined, cls));
      list.append(box);
    }
  } else if (!orders.length) {
    const empty = el("div", undefined, "order-empty");
    empty.append(el("span", "☷"), el("strong", "No orders yet"), el("p", "Your order states, payments and ETAs appear here."));
    list.append(empty);
  }
}
function renderOffers() {
  const list = $("offers");
  list.replaceChildren();
  // Only the demo rider's own synthetic orders are displayed/accepted.
  $("offer-count").textContent = session ? `${pendingOffers.length} pending` : "—";
  for (const offer of pendingOffers) {
    const expiry = Date.parse(offer.expires_at);
    const expires = Number.isFinite(expiry) ? new Date(expiry).toLocaleTimeString([], { hour12: false }) : "—";
    const item = el("li");
    item.append(el("b", orderName(offer.order_id)), el("span", `Expires ${expires}`));
    list.append(item);
  }
  if (!pendingOffers.length) list.append(el("li", phase === 2 ? "Waiting for the worker's next offer." : "No pending offers for this session.", "empty"));
}
function renderRoute() {
  const stops = $("stops");
  stops.replaceChildren();
  for (const stop of plan?.route?.stops ?? []) {
    const item = el("li");
    item.append(el("b", `${stop.action === "PICKUP" ? "Pick up" : "Drop off"} · ${orderName(stop.order_id)}`), el("span", `${stop.cumulative_km.toFixed(2)} km`));
    stops.append(item);
  }
  if (!stops.children.length) stops.append(el("li", phase === 4 ? "All route stops completed." : "No accepted route has been returned yet.", "empty"));
  $("route-distance").textContent = plan?.route ? `${plan.route.distance_km.toFixed(2)} km` : "—";
  $("route-description").textContent = plan ? `${plan.order_count} active · ${plan.method.replaceAll("_", " ")}` : "Awaiting accepted offers";
  $("rider-identity").textContent = session ? `#${short(session.rider.id)}` : "—";
  const live = [...snapshots.values()].filter(s => s.rider_location && s.assigned_rider_id === session?.rider.id && !isTerminal(s.status))
    .sort((a, b) => Date.parse(b.observed_at) - Date.parse(a.observed_at))[0]?.rider_location;
  const location = live ?? riderPoint;
  $("rider-location").textContent = location ? `${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}` : "—";
  const connections = [...streams.values()];
  const streamLabel = !session ? "Awaiting session" : phase === 4 ? "Deliveries confirmed" :
    connections.includes("live") ? "Authenticated SSE" : connections.includes("reconnecting") ? "Reconnecting stream" :
      connections.includes("unavailable") ? "Tracking unavailable" : "Connecting stream";
  $("stream-status").textContent = streamLabel;
  $("stream-status").parentElement.classList.toggle("live", connections.includes("live") || phase === 4);
  $("map-placeholder").hidden = Boolean(session);
  drawRoute($("map"), {
    origin: session?.origin, rider: location, orders: session?.orders,
    stops: plan?.route?.stops, delivered: new Set((session?.orders ?? []).filter(o => snapshots.get(o.id)?.status === "DELIVERED").map(o => o.id)),
  });
}
function render() {
  const orders = session?.orders ?? [];
  $("metric-orders").textContent = orders.length;
  // The only capacity counted is the demo rider's active confirmed orders.
  const active = orders.filter(o => {
    const s = snapshots.get(o.id);
    return s?.assigned_rider_id === session?.rider.id && ["READY", "PICKED_UP"].includes(s.status);
  }).length;
  const capacity = session?.rider.capacity ?? 2;
  $("metric-capacity").textContent = session ? `${active} / ${capacity}` : "—";
  $("capacity-caption").textContent = session ? "Accepted active orders" : "No rider allocated";
  [...$("capacity-bars").children].forEach((bar, index) => bar.classList.toggle("active", index < active));
  $("metric-delivered").textContent = orders.filter(o => snapshots.get(o.id)?.status === "DELIVERED").length;
  $("metric-dispatch").textContent = acceptedTimes.size ? `${Math.round([...acceptedTimes.values()].reduce((sum, ms) => sum + ms, 0) / acceptedTimes.size)} ms` : "—";
  renderOrders(); renderOffers(); renderRoute(); renderDiagnostics();
}

function onSnapshot(order, next) {
  if (!session?.orders.some(current => current.id === order.id)) return;
  const previous = snapshots.get(order.id);
  if (previous && isTerminal(previous.status) && !isTerminal(next.status)) return;
  if (!previous || previous.status !== next.status) log(`${orderName(order.id)} · ${stageLabels[stages.indexOf(next.status)] ?? next.status}`);
  if (next.assigned_rider_id && previous?.assigned_rider_id !== next.assigned_rider_id) log(`${orderName(order.id)} assigned to rider #${short(next.assigned_rider_id)}`);
  snapshots.set(order.id, next);
  render();
}
async function ping(point) {
  const current = session;
  if (!current || heartbeatBusy) return;
  heartbeatBusy = true;
  try {
    await api(`/api/riders/${current.rider.id}/location`, {
      method: "POST", token: current.rider.token, body: { lat: point.latitude, lng: point.longitude },
    });
    if (session !== current) return;
    riderPoint = point;
    lastPing = new Date();
    renderRoute(); renderDiagnostics();
  } finally { heartbeatBusy = false; }
}
async function refreshPlan() {
  plan = await api(`/api/riders/${session.rider.id}/route`, { token: session.rider.token });
  render();
}
async function refreshOffers() {
  if (!session || offersBusy) return;
  offersBusy = true;
  const current = session;
  try {
    const { offers } = await api(`/api/riders/${current.rider.id}/offers`, { token: current.rider.token });
    if (session === current) {
      const ids = new Set(current.orders.map(o => o.id));
      pendingOffers = offers.filter(offer => ids.has(offer.order_id));
      renderOffers();
    }
  } finally { offersBusy = false; }
}
function stopSession() {
  controllers.forEach(controller => controller.abort());
  controllers = [];
  clearInterval(heartbeat);
  clearInterval(offerPoll);
}
async function start() {
  stopSession();
  while (heartbeatBusy || offersBusy) await sleep(50);
  session = null; phase = 0; plan = null; riderPoint = null; lastPing = null;
  snapshots.clear(); streams.clear(); acceptedTimes.clear(); pendingOffers = [];
  events = []; requestTimes = []; requestCount = 0; requestErrors = 0;
  creating = true;
  $("support-order").replaceChildren();
  $("answer").textContent = "Choose an order to ask a question.";
  $("answer").className = "answer";
  setPill("support-mode", "Not requested", "neutral");
  notice("Creating evaluation actors and two unpaid orders…");
  controlState(); render(); renderActivity();
  // Vary the synthetic pickup zone to reduce interference across demo tabs;
  // this is not a guarantee of isolation from other users of the public hook.
  const origin = { latitude: center.latitude + (Math.random() - .5) * .06, longitude: center.longitude + (Math.random() - .5) * .06 };
  const { riders: [rider], restaurants: [restaurant], customers } = await api("/api/eval/actors", {
    method: "POST", body: { riders: 1, restaurants: 1, customers: 2, near: { lat: origin.latitude, lng: origin.longitude }, rider_capacity: 2 },
  });
  const { items } = await api(`/api/restaurants/${restaurant.id}/menu`, { token: restaurant.token });
  session = { rider, restaurant, origin, orders: [] };
  log("Synthetic rider, restaurant and customers created");
  for (let index = 0; index < 2; index++) {
    const customer = customers[index];
    const dropoff = { latitude: origin.latitude + .009 + index * .002, longitude: origin.longitude + .011 + index * .002 };
    const order = await api("/api/orders", {
      method: "POST", token: customer.token, headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { restaurant_id: restaurant.id, delivery_location: dropoff, items: [{ menu_item_id: items[0].id, quantity: 1 }] },
    });
    const entry = { ...order, customer, dropoff };
    session.orders.push(entry);
    const option = el("option", `${orderName(order.id)} · ${short(order.id)}`);
    option.value = order.id;
    $("support-order").append(option);
    log(`${orderName(order.id)} created`);
    const controller = new AbortController();
    controllers.push(controller);
    void streamOrder(entry, controller.signal, snapshot => {
      if (!controller.signal.aborted) onSnapshot(entry, snapshot);
    }, status => {
      if (controller.signal.aborted) return;
      streams.set(entry.id, status);
      renderRoute();
    });
    render();
  }
  await ping(origin);
  heartbeat = setInterval(() => {
    // Route simulation owns location during an active drive action. Never
    // race it with a background ping containing an older coordinate.
    if (session && phase !== 4 && !(running && phase === 3) && riderPoint) {
      void ping(riderPoint).catch(() => notice("Rider heartbeat failed. Check API readiness.", true));
    }
  }, 5000);
  phase = 1; creating = false; controlState(); render();
  notice("Two unpaid orders created. Pay and prepare them to trigger asynchronous dispatch.");
}
const change = (id, token, status) => api(`/api/orders/${id}/status`, { method: "POST", token, body: { status } });
async function prepare() {
  notice("Signing mock payments and preparing both orders…");
  for (const order of session.orders) {
    const current = await api(`/api/orders/${order.id}`, { token: order.customer.token });
    if (current.payment_status !== "SUCCEEDED") {
      const signed = await signMockPayment(order);
      await api("/api/payments/webhook", { method: "POST", ...signed });
      log(`${orderName(order.id)} mock payment confirmed`);
    }
    if (current.status === "PLACED") await change(order.id, session.restaurant.token, "ACCEPTED");
    if (["PLACED", "ACCEPTED"].includes(current.status)) {
      order.readyAt = performance.now();
      await change(order.id, session.restaurant.token, "READY");
    }
  }
  phase = 2; controlState(); render();
  notice("Both orders are READY. The dispatch worker will create offers. Accept promptly.");
  clearInterval(offerPoll);
  offerPoll = setInterval(() => {
    if (phase === 2 && !running) void refreshOffers().catch(() => {});
  }, 1500);
}
async function accept() {
  notice("Waiting for the dispatch worker to create rider offers…");
  const deadline = performance.now() + 75000;
  while (performance.now() < deadline) {
    await refreshOffers();
    for (const offer of pendingOffers) {
      try {
        await api(`/api/riders/${session.rider.id}/offers/${offer.offer_id}/accept`, { method: "POST", token: session.rider.token });
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) continue;
        throw error;
      }
      const order = session.orders.find(o => o.id === offer.order_id);
      if (order.readyAt && !acceptedTimes.has(order.id)) acceptedTimes.set(order.id, performance.now() - order.readyAt);
      log(`${orderName(order.id)} offer accepted`);
    }
    await refreshPlan();
    if (plan.order_count === 2) {
      const checks = await Promise.all(session.orders.map(o => api(`/api/orders/${o.id}`, { token: o.customer.token })));
      if (!checks.every(o => o.assigned_rider_id === session.rider.id)) throw new Error("A different active demo may be sharing this rider. Retry in an isolated session.");
      phase = 3; pendingOffers = []; clearInterval(offerPoll);
      controlState(); render();
      notice("Both orders accepted. The route plan comes directly from the backend.");
      return;
    }
    await sleep(400);
  }
  throw new Error("Offers were not available in time. Retry acceptance or inspect the rider offers API.");
}
async function drive() {
  notice("Sending simulated rider pings and following the backend pickup/dropoff sequence…");
  // If a heartbeat was already in flight, let it finish first.
  while (heartbeatBusy) await sleep(100);
  for (let index = 0; index < 4; index++) {
    await refreshPlan();
    const stop = plan?.route?.stops?.[0];
    if (!stop) break;
    if (!session.orders.some(o => o.id === stop.order_id)) throw new Error("Unexpected order in the route. Do not drive another demo's orders.");
    const from = riderPoint;
    for (let step = 1; step <= 2; step++) {
      await sleep(2500);
      await ping({ latitude: from.latitude + (stop.latitude - from.latitude) * step / 2, longitude: from.longitude + (stop.longitude - from.longitude) * step / 2 });
      await refreshPlan();
    }
    await change(stop.order_id, session.rider.token, stop.action === "PICKUP" ? "PICKED_UP" : "DELIVERED");
    log(`${orderName(stop.order_id)} · ${stop.action === "PICKUP" ? "Pickup confirmed" : "Delivery confirmed"}`);
  }
  await refreshPlan();
  const checks = await Promise.all(session.orders.map(o => api(`/api/orders/${o.id}`, { token: o.customer.token })));
  if (!checks.every(o => o.status === "DELIVERED")) throw new Error("Route is not complete. Retry Drive route.");
  for (const order of checks) snapshots.set(order.id, { ...snapshots.get(order.id), status: order.status, payment_status: order.payment_status, eta_minutes: null });
  phase = 4; clearInterval(heartbeat); clearInterval(offerPoll);
  pendingOffers = [];
  controlState(); render();
  notice("Both deliveries confirmed by the order API. Ask support or run a new demo.");
  log("Session complete · 2/2 orders delivered");
}
async function run() {
  if (phase === 0 || phase === 4) await start();
  if (phase === 1) await prepare();
  if (phase === 2) await accept();
  if (phase === 3) await drive();
}
async function ask(question) {
  const order = session?.orders.find(o => o.id === $("support-order").value);
  if (!order || asking) return;
  asking = true; controlState();
  $("answer").className = "answer busy";
  $("answer").textContent = "Reading the selected order…";
  setPill("support-mode", "Reading order", "neutral");
  try {
    const result = await api("/api/support/ask", { method: "POST", token: order.customer.token, body: { order_id: order.id, question } });
    $("answer").textContent = result.answer;
    $("answer").className = "answer";
    setPill("support-mode", result.mode === "model" ? `Model · ${result.tool}` : `Local · ${result.tool}`, result.mode === "model" ? "" : "neutral");
    log(`Support read ${orderName(order.id)} · ${result.mode}`);
  } catch (error) {
    $("answer").textContent = error.message;
    $("answer").className = "answer error";
    setPill("support-mode", "Request failed", "error");
  } finally { asking = false; controlState(); }
}
async function refreshHealth() {
  if (healthBusy) return;
  healthBusy = true;
  try {
    await api("/ready", { measure: false });
    $("health").className = "health ok";
    $("health-text").textContent = "API ready";
  } catch {
    $("health").className = "health bad";
    $("health-text").textContent = "API unavailable";
  }
  try {
    const policy = await api("/api/eval/dispatch-policy", { measure: false });
    setPill("batch-badge", policy.route_batching ? "Route batching enabled" : "Nearest-first", policy.route_batching ? "" : "neutral");
    setPill("surge-badge", policy.surge_dispatch ? "Surge enabled" : "Surge disabled", policy.surge_dispatch ? "" : "neutral");
    const sample = policy.surge_sample;
    const content = $("surge-content");
    content.replaceChildren();
    if (!sample) content.textContent = "No worker sample yet.";
    else if (!sample.zones.length) content.textContent = "No queued orders in the current worker sample.";
    else for (const zone of sample.zones.slice(0, 3)) {
      const row = el("div", undefined, "zone");
      const left = el("div");
      left.append(el("b", `${zone.demand} waiting · ${zone.free_slots} free slots`), el("small", `Zone ${zone.zone}`));
      row.append(left, el("strong", `${zone.search_radius_km} km`));
      content.append(row);
    }
  } catch {
    setPill("batch-badge", "Policy unavailable", "warn");
    setPill("surge-badge", "Policy unavailable", "warn");
    $("surge-content").textContent = "Unable to retrieve the current worker sample.";
  } finally { healthBusy = false; }
}

$("start").addEventListener("click", () => action(start));
$("run").addEventListener("click", () => action(run));
$("prepare").addEventListener("click", () => action(prepare));
$("accept").addEventListener("click", () => action(accept));
$("drive").addEventListener("click", () => action(drive));
$("where").addEventListener("click", () => ask("Where is my order?"));
$("late").addEventListener("click", () => ask("Why is it late?"));
function updateNavigation() {
  const target = location.hash || "#overview";
  for (const link of document.querySelectorAll(".sidebar nav a")) {
    if (link.getAttribute("href") === target) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
window.addEventListener("hashchange", updateNavigation);
updateNavigation();
window.addEventListener("resize", renderRoute);
window.addEventListener("pagehide", () => { stopSession(); clearInterval(healthPoll); });
controlState(); render(); void refreshHealth(); healthPoll = setInterval(refreshHealth, 5000);
