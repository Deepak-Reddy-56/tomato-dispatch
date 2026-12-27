import { createClient, HttpError, isTerminal, percentile95, signMockPayment, sleep, streamOrder } from "./client.js";
import { drawRoute, pathLength } from "./route-map.js";
import { chooseFleetZones, demoDropoffs, roadPath, roadRoute, splitRoadPath } from "./demo-roads.js";

const $ = id => document.getElementById(id);
const scenario = () => ({pair: { riders: 1, capacity: 2 }, batch: { riders: 1, capacity: 5 }, fleet: { riders: 3, capacity: 2 }})[$("scenario").value];
const stages = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
const stageLabels = ["Placed", "Accepted", "Ready", "Picked up", "Delivered"];
const phaseLabels = ["Not started", "Orders created", "Ready", "Assigned", "Complete"];
const routeColors = ["#28754f", "#315db5", "#ad5d1d"];
const motionByRider = new Map();
let session = null, phase = 0, running = false, creating = false, asking = false;
let heartbeat, offerPoll, healthPoll, heartbeatBusy = false, offersBusy = false, healthBusy = false;
let controllers = [], plans = new Map(), pendingOffers = [], riderPoints = new Map(), lastPing = null;
let focusId = null;
let streetMap = true; // Synthetic demo only; signed-in users choose whether to load tiles.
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
function riderName(riderId) {
  const index = session?.riders.findIndex(r => r.id === riderId) ?? -1;
  return index >= 0 ? `Rider ${index + 1}` : "Awaiting rider";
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
  $("scenario").disabled = running || (phase > 0 && phase < 4);
  $("street-map").disabled = !session;
  $("start").disabled = running || asking || (phase > 0 && phase < 4);
  $("start").textContent = phase === 4 ? "Create new orders" : "Create orders";
  $("run").disabled = running || asking;
  $("run").textContent = running ? "Demo running…" : phase > 0 && phase < 4 ? "Resume demo →" : "Run demo →";
  [["prepare", 1], ["accept", 2], ["drive", 3]].forEach(([id, step]) => {
    const button = $(id);
    button.disabled = running || asking || phase !== step;
    button.classList.toggle("complete", phase > step);
    button.classList.toggle("active-step", running && phase === step);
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
  identity.append(el("b", orderName(order.id)), el("span", "#" + short(order.id), "order-id"));
  const badge = el("span", stageLabels[stages.indexOf(state)] ?? state,
    `order-status ${state === "CANCELLED" ? "cancelled" : state === "PLACED" ? "pending" : ""}`);
  heading.append(identity, badge);
  const details = el("div", undefined, "order-detail");
  details.append(el("span", paid ? "Paid" : "Payment pending"),
    el("strong", state === "DELIVERED" ? "Delivered" :
      Number.isFinite(snapshot?.eta_minutes) ? `ETA ${snapshot.eta_minutes} min` : "ETA pending"));
  const reached = stages.indexOf(state);
  const timeline = el("ol", undefined, "timeline");
  timeline.setAttribute("aria-label", "Order progress");
  stageLabels.forEach((label, index) => {
    const step = el("li", undefined, index <= reached ? "done" : "");
    if (index === reached) step.setAttribute("aria-current", "step");
    step.append(el("span", label, "sr-only"));
    timeline.append(step);
  });
  card.append(heading, timeline, details);
  if (state === "DELIVERED") card.classList.add("order-delivered");
  return card;
}
function renderOrders() {
  const list = $("orders");
  list.replaceChildren();
  const orders = session?.orders ?? [];
  $("order-count").textContent = `${orders.length} order${orders.length === 1 ? "" : "s"}`;
  for (const [index, group] of (session?.groups ?? []).entries()) {
    const groupOrders = orders.filter(o => o.group === group);
    if (!groupOrders.length) continue;
    const section = el("section", undefined, "order-group");
    const header = el("div", undefined, "order-group-header");
    const name = el("span", undefined, "group-name");
    name.append(el("i", undefined, `route-dot route-color-${index}`), el("b", group.zone.name));
    const assigned = groupOrders.every(order => snapshots.get(order.id)?.assigned_rider_id === group.rider.id);
    header.append(name, el("span", assigned ? riderName(group.rider.id) : "Awaiting assignment", "subtle"));
    section.append(header, ...groupOrders.map(renderOrder));
    list.append(section);
  }
  if (creating) {
    if (orders.length < scenario().riders * scenario().capacity) {
      const box = el("div", "Creating remaining orders…", "order loading-order");
      list.append(box);
    }
  } else if (!orders.length) {
    const empty = el("div", undefined, "order-empty");
    empty.append(el("strong", "No orders yet"), el("p", "Create a demo to see live order results."));
    list.append(empty);
  }
}

function renderResults() {
  const orders = session?.orders ?? [], assignments = session?.verifiedAssignments;
  const delivered = orders.filter(o => snapshots.get(o.id)?.status === "DELIVERED").length;
  $("result-assigned").textContent = orders.length ? `${assignments?.size ?? 0} / ${orders.length}` : "—";
  $("result-delivered").textContent = orders.length ? `${delivered} / ${orders.length}` : "—";
  $("delivery-progress").max = Math.max(1, orders.length);
  $("delivery-progress").value = delivered;
  $("result-load").textContent = session?.peakLoad ? `${session.peakLoad.active} / ${session.peakLoad.capacity}` : "—";
  $("session-results").classList.toggle("verified", phase === 4);
  setPill("results-state", phase === 4 ? "Verified" : orders.length ? "In progress" : "Not started", phase === 4 ? "" : "neutral");
  $("result-note").textContent = phase === 4
    ? "Final authenticated reads confirm payment, delivery and unchanged assignment for every order."
    : phase === 3 ? "Assignments checked against order reads. Delivery updates arrive live."
    : orders.length ? "Assignment verification follows offer acceptance." : "Results appear as the backend confirms each stage.";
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
    item.append(el("b", orderName(offer.order_id) + " · " + riderName(offer.rider.id)), el("span", `Expires ${expires}`));
    list.append(item);
  }
  if (!pendingOffers.length) list.append(el("li", phase === 2 ? "Waiting for the worker's next offer." : "No pending offers for this session.", "empty"));
}
function renderFocus() {
  const riders = session?.riders ?? [];
  const container = $("rider-focus");
  $("map-focus").hidden = !riders.length;
  $("focus-overview").hidden = riders.length < 2;
  $("focus-overview").disabled = !riders.length;
  $("focus-overview").setAttribute("aria-pressed", String(!focusId));
  // Keep the button nodes stable while live SSE and GPS updates arrive.
  if (container.children.length !== riders.length ||
      riders.some((rider, index) => container.children[index]?.dataset.rider !== rider.id)) {
    container.replaceChildren(...riders.map((rider, index) => {
      const button = el("button", undefined, "rider-choice");
      button.type = "button";
      button.dataset.rider = rider.id;
      const title = el("span", undefined, "rider-choice-title");
      title.append(el("i", undefined, `route-dot route-color-${index}`), el("b", riderName(rider.id)));
      button.append(title, el("span", rider.zone.name, "rider-area"), el("small", "", "rider-progress"));
      button.addEventListener("click", () => {
        focusId = rider.id;
        renderRoute();
      });
      return button;
    }));
  }
  for (const [index, rider] of riders.entries()) {
    const button = container.children[index];
    const group = session.groups[index];
    const orders = session.orders.filter(o => o.group === group);
    const delivered = orders.filter(o => snapshots.get(o.id)?.status === "DELIVERED").length;
    const active = orders.filter(o => {
      const snap = snapshots.get(o.id);
      return snap?.assigned_rider_id === rider.id && ["READY", "PICKED_UP"].includes(snap.status);
    }).length;
    button.setAttribute("aria-pressed", String(riders.length === 1 || focusId === rider.id));
    button.querySelector(".rider-progress").textContent = `${delivered}/${group.orderCount} delivered · ${active}/${rider.capacity} active`;
  }
}

function renderRoute() {
  renderFocus();
  const stops = $("stops");
  stops.replaceChildren();
  const riders = session?.riders ?? [];
  const chosen = riders.find(rider => rider.id === focusId);
  const overview = riders.length > 1 && !chosen;
  const visible = chosen ? [chosen] : riders;
  const visibleIds = new Set(visible.map(r => r.id));
  const visibleOrders = (session?.orders ?? []).filter(o => visibleIds.has(o.group.rider.id));
  const routed = [...plans.entries()].filter(([id]) => visibleIds.has(id));
  let stopCount = 0;
  for (const [riderId, plan] of routed) {
    for (const stop of plan?.route?.stops ?? []) {
      const item = el("li");
      item.append(el("b", `${stop.action === "PICKUP" ? "Pick up" : "Drop off"} · ${orderName(stop.order_id)} · ${riderName(riderId)}`), el("span", `${stop.cumulative_km.toFixed(2)} km`));
      stops.append(item); stopCount++;
    }
  }
  if (!stops.children.length) stops.append(el("li", phase === 4 ? "All route stops completed." : "No accepted route has been returned yet.", "empty"));
  $("route-stop-count").textContent = stopCount ? `${stopCount} remaining` : "";
  $("route-distance").textContent = routed.length ? `${routed.reduce((sum, [, p]) => sum + (p.route?.distance_km ?? 0), 0).toFixed(2)} km` : "—";
  $("route-description").textContent = routed.length ? `${routed.reduce((sum, [, p]) => sum + p.order_count, 0)} active · geographic estimate` : "Awaiting accepted offers";
  $("rider-identity").textContent = overview ? `${riders.length} simulated riders` : visible[0] ? `${riderName(visible[0].id)} · ${visible[0].zone.name}` : "—";
  $("map-title").textContent = overview ? "Bengaluru · fleet overview" : visible[0] ? visible[0].zone.name + " · live route" : "Live delivery map";
  $("map-caption").textContent = overview ? "Separate restaurants, riders and delivery corridors" : "Confirmed simulated GPS on real Bengaluru roads";
  $("map-hint").textContent = overview ? "Select any rider above to inspect its pickup, dropoffs and route." :
    visible.length ? "Follow the coloured road line through the pickup and delivery stops." : "Create a session to inspect individual rider routes.";
  $("route-legend").hidden = overview;
  const markers = visible.flatMap(rider => {
    const live = [...snapshots.values()].filter(s => s.rider_location && s.assigned_rider_id === rider.id && !isTerminal(s.status))
      .sort((a, b) => Date.parse(b.observed_at) - Date.parse(a.observed_at))[0]?.rider_location;
    const point = riderPoints.get(rider.id) ?? live;
    return point ? [{ point, key: rider.id, color: routeColors[riders.indexOf(rider)],
      label: overview ? `${riderName(rider.id)} · ${rider.zone.name}` : riderName(rider.id) }] : [];
  });
  const location = markers[0]?.point;
  $("rider-location").textContent = location ? overview ? `${markers.length} confirmed positions` : `${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)}` : "—";
  const connections = [...streams.values()];
  const streamLabel = !session ? "Awaiting session" : phase === 4 ? "Deliveries confirmed" :
    connections.includes("live") ? "Authenticated SSE" : connections.includes("reconnecting") ? "Reconnecting stream" :
      connections.includes("unavailable") ? "Tracking unavailable" : "Connecting stream";
  $("stream-status").textContent = streamLabel;
  $("stream-status").parentElement.classList.toggle("live", connections.includes("live") || phase === 4);
  $("map-placeholder").hidden = Boolean(session);
  $("street-map").disabled = !session;
  $("street-map").textContent = streetMap ? "Hide street map" : "Show street map";
  $("street-map").setAttribute("aria-pressed", String(streetMap));
  $("map-attribution").hidden = !streetMap || !session;
  const roadPaths = [], motionPaths = {};
  let routeUnavailable = false;
  for (const rider of visible) {
    const motion = motionByRider.get(rider.id);
    if (motion) motionPaths[rider.id] = motion;
    const stops = plans.get(rider.id)?.route?.stops ?? [];
    const point = riderPoints.get(rider.id);
    if (!point || !stops.length) continue;
    if (stops.some(stop => !session.orders.some(order => order.id === stop.order_id && order.group.rider.id === rider.id))) {
      routeUnavailable = true; continue;
    }
    try {
      const planned = roadRoute(rider.zone, point, stops);
      roadPaths.push({ points: motion?.length > 1 ? [...motion, ...planned.slice(1)] : planned,
        color: routeColors[riders.indexOf(rider)] });
    } catch { routeUnavailable = true; }
  }
  $("road-replay").textContent = session ? routeUnavailable ? "Road replay unavailable for a stop"
    : (overview ? `${riders.length} areas` : visible[0]?.zone.name ?? "") + " · recorded road geometry" : "Road replay begins with a demo session";
  $("routing-attribution").hidden = !session;
  $("routing-engine").hidden = !session;
  drawRoute($("map"), {
    origin: overview ? null : visible[0]?.zone.origin,
    overview, origins: overview ? visible.map(rider => rider.zone.origin) : [],
    extentPoints: visibleOrders.map(order => order.dropoff),
    riders: markers, orders: overview ? [] : visibleOrders.map(order => ({ id: order.id, dropoff: order.dropoff,
      label: `Drop ${session.orders.indexOf(order) + 1}${snapshots.get(order.id)?.status === "DELIVERED" ? " ✓" : ""}` })),
    roadPaths, motionPaths,
    delivered: new Set((session?.orders ?? []).filter(o => snapshots.get(o.id)?.status === "DELIVERED").map(o => o.id)),
    streetMap, sessionKey: riders[0]?.id, onMapStatus: message => { $("map-mode").textContent = message; },
  });
}
function render() {
  const orders = session?.orders ?? [];
  $("metric-orders").textContent = orders.length;
  const riders = session?.riders ?? [];
  const active = orders.filter(o => {
    const snapshot = snapshots.get(o.id);
    return riders.some(r => r.id === snapshot?.assigned_rider_id) && ["READY", "PICKED_UP"].includes(snapshot.status);
  }).length;
  const capacity = riders.reduce((sum, r) => sum + r.capacity, 0);
  $("metric-capacity").textContent = session ? `${active} / ${capacity}` : "—";
  $("capacity-caption").textContent = session ? "Accepted active orders / fleet slots" : "No rider allocated";
  if ($("capacity-bars").children.length !== (capacity || 2)) {
    $("capacity-bars").replaceChildren(...Array.from({ length: capacity || 2 }, () => el("i")));
  }
  [...$("capacity-bars").children].forEach((bar, index) => bar.classList.toggle("active", index < active));
  $("metric-delivered").textContent = orders.filter(o => snapshots.get(o.id)?.status === "DELIVERED").length;
  $("metric-dispatch").textContent = acceptedTimes.size ? `${Math.round([...acceptedTimes.values()].reduce((sum, ms) => sum + ms, 0) / acceptedTimes.size)} ms` : "—";
  renderOrders(); renderResults(); renderOffers(); renderRoute(); renderDiagnostics();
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
async function ping(rider, point, motion = null) {
  const current = session;
  if (!current) return;
  await api(`/api/riders/${rider.id}/location`, {
    method: "POST", token: rider.token, body: { lat: point.latitude, lng: point.longitude },
  });
  if (session !== current) return;
  riderPoints.set(rider.id, point);
  if (motion) motionByRider.set(rider.id, motion);
  else motionByRider.delete(rider.id);
  lastPing = new Date();
  renderRoute(); renderDiagnostics();
}
async function refreshPlan() {
  const current = session;
  const pairs = await Promise.all(current.riders.map(async rider => [
    rider.id, await api(`/api/riders/${rider.id}/route`, { token: rider.token }),
  ]));
  if (session === current) { plans = new Map(pairs); render(); }
}
async function refreshOffers() {
  if (!session || offersBusy) return;
  offersBusy = true;
  const current = session;
  try {
    const groups = await Promise.all(current.riders.map(async rider => {
      const { offers } = await api(`/api/riders/${rider.id}/offers`, { token: rider.token });
      return offers.map(offer => ({ ...offer, rider }));
    }));
    if (session === current) {
      const ids = new Set(current.orders.map(o => o.id));
      pendingOffers = groups.flat().filter(offer => ids.has(offer.order_id));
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
  const previousZones = session?.groups.map(group => group.zone.name) ?? [];
  session = null; focusId = null; phase = 0; plans.clear(); riderPoints.clear(); motionByRider.clear(); lastPing = null;
  snapshots.clear(); streams.clear(); acceptedTimes.clear(); pendingOffers = [];
  events = []; requestTimes = []; requestCount = 0; requestErrors = 0;
  creating = true;
  $("support-order").replaceChildren();
  $("answer").textContent = "Choose an order to ask a question.";
  $("answer").className = "answer";
  setPill("support-mode", "Not requested", "neutral");
  const config = scenario(), orderCount = config.riders * config.capacity;
  notice(`Creating evaluation actors and ${orderCount} unpaid orders…`);
  controlState(); render(); renderActivity();
  // Create one restaurant and rider in each independent road fixture.
  // Dispatch still chooses and offers to riders through the normal queue.
  const zones = chooseFleetZones(config.riders, previousZones);
  session = { riders: [], groups: [], orders: [], verifiedAssignments: new Map() };
  for (const zone of zones) {
    const { riders: [actor], restaurants: [restaurant], customers } = await api("/api/eval/actors", {
      method: "POST", body: { riders: 1, restaurants: 1, customers: config.capacity,
        near: { lat: zone.origin.latitude, lng: zone.origin.longitude }, rider_capacity: config.capacity },
    });
    const rider = { ...actor, zone };
    const group = { zone, rider, restaurant, orderCount: config.capacity };
    session.riders.push(rider);
    session.groups.push(group);
    await ping(rider, zone.starts[0]);
    const { items } = await api(`/api/restaurants/${restaurant.id}/menu`, { token: restaurant.token });
    log(`${riderName(rider.id)} and restaurant created in ${zone.name}`);
    const dropoffs = demoDropoffs(zone, config.capacity);
    for (const [index, dropoff] of dropoffs.entries()) {
      const customer = customers[index];
      const order = await api("/api/orders", {
        method: "POST", token: customer.token, headers: { "Idempotency-Key": crypto.randomUUID() },
        body: { restaurant_id: restaurant.id, delivery_location: dropoff, items: [{ menu_item_id: items[0].id, quantity: 1 }] },
      });
      const entry = { ...order, customer, group, dropoff };
      session.orders.push(entry);
      const option = el("option", `${orderName(order.id)} · ${zone.name}`);
      option.value = order.id;
      $("support-order").append(option);
      log(`${orderName(order.id)} created in ${zone.name}`);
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
  }
  heartbeat = setInterval(() => {
    // Route simulation owns location during an active drive action. Never
    // race it with a background ping containing an older coordinate.
    if (session && phase !== 4 && !(running && phase === 3) && !heartbeatBusy) {
      heartbeatBusy = true;
      const current = session;
      void Promise.all(current.riders.map(rider => ping(rider, riderPoints.get(rider.id))))
        .catch(() => notice("Rider heartbeat failed. Check API readiness.", true))
        .finally(() => { heartbeatBusy = false; });
    }
  }, 5000);
  phase = 1; creating = false; controlState(); render();
  notice(`${orderCount} unpaid orders created. Pay and prepare them to trigger asynchronous dispatch.`);
}
const change = (id, token, status) => api(`/api/orders/${id}/status`, { method: "POST", token, body: { status } });
async function prepare() {
  notice("Signing mock payments and preparing orders…");
  for (const order of session.orders) {
    const current = await api(`/api/orders/${order.id}`, { token: order.customer.token });
    if (current.payment_status !== "SUCCEEDED") {
      const signed = await signMockPayment(order);
      await api("/api/payments/webhook", { method: "POST", ...signed });
      log(`${orderName(order.id)} mock payment confirmed`);
    }
    if (current.status === "PLACED") await change(order.id, order.group.restaurant.token, "ACCEPTED");
    if (["PLACED", "ACCEPTED"].includes(current.status)) {
      order.readyAt = performance.now();
      await change(order.id, order.group.restaurant.token, "READY");
    }
  }
  phase = 2; controlState(); render();
  notice("Orders are READY. The dispatch worker will create offers. Accept promptly.");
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
        await api(`/api/riders/${offer.rider.id}/offers/${offer.offer_id}/accept`, { method: "POST", token: offer.rider.token });
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) continue;
        throw error;
      }
      const order = session.orders.find(o => o.id === offer.order_id);
      if (order.readyAt && !acceptedTimes.has(order.id)) acceptedTimes.set(order.id, performance.now() - order.readyAt);
      log(`${orderName(order.id)} offer accepted`);
    }
    await refreshPlan();
    if ([...plans.values()].reduce((sum, plan) => sum + plan.order_count, 0) >= session.orders.length) {
      const checks = await Promise.all(session.orders.map(o => api(`/api/orders/${o.id}`, { token: o.customer.token })));
      // The fixture network is intentionally local. Verify the real
      // asynchronous worker chose the nearby zone rider, rather than faking it.
      if (!checks.every(check => session.orders.find(order => order.id === check.id)?.group.rider.id === check.assigned_rider_id)) {
        throw new Error("An order was assigned outside its demo zone. Start a new evaluation session.");
      }
      session.verifiedAssignments = new Map(checks.map(check => [check.id, check.assigned_rider_id]));
      const loads = session.riders.map(rider => ({
        active: checks.filter(check => check.assigned_rider_id === rider.id).length, capacity: rider.capacity,
      }));
      if (loads.some(load => load.active > load.capacity)) throw new Error("Capacity verification failed.");
      session.peakLoad = loads.reduce((peak, load) => load.active > peak.active ? load : peak, loads[0]);
      for (const check of checks) snapshots.set(check.id, { ...snapshots.get(check.id), ...check });
      phase = 3; pendingOffers = []; clearInterval(offerPoll);
      controlState(); render();
      notice("All orders accepted. Route plans come directly from the backend.");
      return;
    }
    await sleep(400);
  }
  throw new Error("Offers were not available in time. Retry acceptance or inspect the rider offers API.");
}
async function drive() {
  notice("Following recorded Bengaluru roads and sending confirmed rider pings in backend stop order…");
  // If a heartbeat was already in flight, let it finish first.
  while (heartbeatBusy) await sleep(100);
  // Independently advance each rider. Every simulated movement is acknowledged
  // by the same public location endpoint before the marker moves.
  const results = await Promise.allSettled(session.riders.map(async rider => {
    for (let index = 0; index < session.orders.length * 2; index++) {
      const plan = await api(`/api/riders/${rider.id}/route`, { token: rider.token });
      plans.set(rider.id, plan); render();
      const stop = plan.route?.stops?.[0];
      if (!stop) break;
      if (!session.orders.some(o => o.id === stop.order_id && o.group.rider.id === rider.id)) throw new Error("Unexpected order in the route. Do not drive another demo’s orders.");
      const path = roadPath(rider.zone, riderPoints.get(rider.id), stop);
      const km = pathLength(path);
      const chunks = splitRoadPath(path, km > 1 ? 3 : km > .25 ? 2 : 1);
      for (const chunk of chunks) {
        // Accelerated demonstration; no actual travel times are represented.
        // Acknowledged samples are on real road geometry. All intervening bends
        // remain in the motion path, rather than drawing a chord between pings.
        await sleep(km ? 2500 : 300);
        await ping(rider, chunk.at(-1), chunk);
      }
      if (km) await sleep(2000); // finish visual arrival before the status changes
      await change(stop.order_id, rider.token, stop.action === "PICKUP" ? "PICKED_UP" : "DELIVERED");
      log(`Rider ${session.riders.indexOf(rider) + 1} · ${orderName(stop.order_id)} · ${stop.action === "PICKUP" ? "Pickup confirmed" : "Delivery confirmed"}`);
    }
  }));
  const failed = results.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
  await refreshPlan();
  const checks = await Promise.all(session.orders.map(o => api(`/api/orders/${o.id}`, { token: o.customer.token })));
  if (!checks.every(o => o.status === "DELIVERED" && o.payment_status === "SUCCEEDED" &&
      session.verifiedAssignments.get(o.id) === o.assigned_rider_id)) {
    throw new Error("Final delivery, payment or assignment verification failed. Inspect the order API.");
  }
  for (const order of checks) snapshots.set(order.id, { ...snapshots.get(order.id), status: order.status, payment_status: order.payment_status, assigned_rider_id: order.assigned_rider_id, eta_minutes: null });
  phase = 4; clearInterval(heartbeat); clearInterval(offerPoll);
  pendingOffers = [];
  controlState(); render();
  notice("All deliveries confirmed by the order API. Ask support or run a new demo.");
  log(`Session complete · ${checks.length}/${checks.length} orders delivered`);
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

$("focus-overview").addEventListener("click", () => { focusId = null; renderRoute(); });
$("start").addEventListener("click", () => action(start));
$("run").addEventListener("click", () => action(run));
$("prepare").addEventListener("click", () => action(prepare));
$("accept").addEventListener("click", () => action(accept));
$("drive").addEventListener("click", () => action(drive));
$("where").addEventListener("click", () => ask("Where is my order?"));
$("late").addEventListener("click", () => ask("Why is it late?"));
function updateNavigation() {
  const target = location.hash || "#overview";
  if (target === "#diagnostics") $("diagnostics").open = true;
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

$("street-map").addEventListener("click", () => {
  streetMap = !streetMap;
  renderRoute();
});
