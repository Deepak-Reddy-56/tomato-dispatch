const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const initial = { latitude: 12.93, longitude: 77.65 };
const stages = ["PLACED", "ACCEPTED", "READY", "PICKED_UP", "DELIVERED"];
let session = null, heartbeat, running = false, phase = 0, policy = null;
let snapshots = new Map(), controllers = [], plan = null, riderPoint = initial;
const acceptedTimes = new Map();

async function api(path, { method = "GET", token, body, headers = {}, signal } = {}) {
  const response = await fetch(path, { method, signal: signal ?? AbortSignal.timeout(15000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const raw = await response.text();
  if (!response.ok) {
    let message = raw;
    try { message = JSON.parse(raw).error?.message ?? raw; } catch {}
    throw new Error(`${response.status} ${message.slice(0, 180)}`);
  }
  return raw ? JSON.parse(raw) : null;
}

function notice(message, error = false) {
  $("notice").textContent = message;
  $("notice").classList.toggle("error", error);
}
function controlState() {
  $("start").disabled = running || (phase > 0 && phase < 4);
  $("start").replaceChildren(document.createTextNode(phase === 4 ? "New demo →" : "Start demo →"));
  $("prepare").disabled = running || phase !== 1;
  $("accept").disabled = running || phase !== 2;
  $("drive").disabled = running || phase !== 3;
  for (const id of ["where", "late", "support-order"]) $(id).disabled = !session?.orders.length;
}
async function action(task) {
  if (running) return;
  running = true; controlState();
  try { await task(); }
  catch (error) { notice(error.message ?? "Request failed", true); }
  finally { running = false; controlState(); render(); }
}
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function short(id) { return id.slice(0, 8); }
function orderNames(id) {
  const index = session?.orders.findIndex(o => o.id === id) ?? -1;
  return index < 0 ? short(id) : `Order ${index + 1}`;
}

function render() {
  const orders = session?.orders ?? [];
  $("metric-orders").textContent = orders.length;
  const active = orders.filter(o => {
    const s = snapshots.get(o.id);
    return s?.assigned_rider_id && ["READY", "PICKED_UP"].includes(s.status);
  }).length;
  $("metric-capacity").textContent = `${active} / 2`;
  $("metric-delivered").textContent = orders.filter(o => snapshots.get(o.id)?.status === "DELIVERED").length;
  $("metric-dispatch").textContent = acceptedTimes.size ? `${Math.round([...acceptedTimes.values()].reduce((a,b) => a+b,0)/acceptedTimes.size)} ms` : "—";
  const list = $("orders");
  list.replaceChildren();
  if (!orders.length) list.append(element("p", "No orders yet.", "empty"));
  for (const o of orders) {
    const tracking = snapshots.get(o.id);
    const state = tracking?.status ?? o.status;
    const box = element("article", undefined, "order");
    const head = element("div", undefined, "order-header");
    head.append(element("b", `${orderNames(o.id)} · ${short(o.id)}`), element("span", state, "order-status"));
    const detail = element("div", undefined, "order-detail");
    detail.append(element("span", tracking?.payment_status === "SUCCEEDED" ? "Paid" : "Payment pending"),
      element("span", Number.isFinite(tracking?.eta_minutes) ? `ETA ${tracking.eta_minutes} min · ${tracking.eta_status}` : "ETA —"));
    const timeline = element("div", undefined, "timeline");
    timeline.setAttribute("aria-label", `Order status ${state}`);
    stages.forEach((stage, i) => timeline.append(element("i", undefined, stages.indexOf(state) >= i ? "done" : "")));
    box.append(head, detail, timeline); list.append(box);
  }
  const stops = $("stops");
  stops.replaceChildren();
  for (const stop of plan?.route?.stops ?? []) {
    const row = element("li");
    row.append(element("b", `${stop.action === "PICKUP" ? "Pick up" : "Drop off"} · ${orderNames(stop.order_id)}`),
      element("span", `${stop.cumulative_km.toFixed(2)} km`));
    stops.append(row);
  }
  $("route-distance").textContent = plan?.route ? `${plan.route.distance_km.toFixed(2)} km` : "—";
  $("route-description").textContent = plan?.route ? `${plan.order_count} accepted order(s) · ${plan.method.replaceAll("_", " ")}` :
    "Accept offers to see the planned route.";
  drawMap();
}

function drawMap() {
  const canvas = $("map");
  const width = Math.max(100, canvas.clientWidth), height = Math.max(100, canvas.clientHeight);
  const dpr = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width*dpr); canvas.height = Math.round(height*dpr);
  const ctx = canvas.getContext("2d"); ctx.scale(dpr, dpr);
  ctx.fillStyle = "#e8eee6"; ctx.fillRect(0,0,width,height);
  ctx.strokeStyle = "#d6e0d4"; ctx.lineWidth = 1;
  for (let x=0;x<width;x+=28) { ctx.beginPath();ctx.moveTo(x,0);ctx.lineTo(x,height);ctx.stroke(); }
  for (let y=0;y<height;y+=28) { ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke(); }
  if (!session) {
    ctx.fillStyle="#77887a";ctx.font="13px system-ui";ctx.textAlign="center";
    ctx.fillText("Waiting for demo rider and orders",width/2,height/2);return;
  }
  const live = [...snapshots.values()].find(s => s.rider_location)?.rider_location ?? riderPoint;
  const pts = [initial,live,...session.orders.map(o=>o.dropoff),...(plan?.route?.stops ?? [])];
  const minLat=Math.min(...pts.map(p=>p.latitude))-.002, maxLat=Math.max(...pts.map(p=>p.latitude))+.002;
  const minLng=Math.min(...pts.map(p=>p.longitude))-.002, maxLng=Math.max(...pts.map(p=>p.longitude))+.002;
  const xy = p => [35+(p.longitude-minLng)/(maxLng-minLng)*(width-70), 26+(maxLat-p.latitude)/(maxLat-minLat)*(height-82)];
  const marker = (p,color,label,offset=0) => {
    const [x,y]=xy(p);ctx.beginPath();ctx.arc(x,y,8,0,Math.PI*2);ctx.fillStyle=color;ctx.fill();ctx.strokeStyle="#fff";ctx.lineWidth=2;ctx.stroke();
    ctx.fillStyle="#223d31";ctx.font="bold 11px system-ui";ctx.textAlign="center";ctx.fillText(label,x,y-13-offset);
  };
  if (plan?.route?.stops?.length) {
    ctx.beginPath();const [x,y]=xy(live);ctx.moveTo(x,y);
    for (const p of plan.route.stops) ctx.lineTo(...xy(p));
    ctx.strokeStyle="#2b7756";ctx.lineWidth=3;ctx.setLineDash([8,5]);ctx.stroke();ctx.setLineDash([]);
  }
  marker(initial,"#ed573f","Restaurant");
  session.orders.forEach((o,i)=>marker(o.dropoff,"#4b73d3",`Drop ${i+1}`,i*11));
  marker(live,"#2b7756","Rider",14);
}

async function track(order, signal) {
  // Stream with bearer authentication; reconnect on a transient disconnect.
  while (!signal.aborted) {
    try {
      const response = await fetch(`/api/orders/${order.id}/track`, {
        signal, headers: { Authorization: `Bearer ${order.customer.token}`, Accept: "text/event-stream" } });
      if (!response.ok || !response.body) throw new Error("Tracking unavailable");
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = "";
      try {
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, {stream:true}).replaceAll("\r","");
          let end;
          while ((end=buffer.indexOf("\n\n")) !== -1) {
            const block=buffer.slice(0,end);buffer=buffer.slice(end+2);
            const data=block.split("\n").find(line=>line.startsWith("data: "));
            if (!data) continue;
            const next=JSON.parse(data.slice(6));
            snapshots.set(order.id,next);render();
            if (["DELIVERED","CANCELLED"].includes(next.status)) return;
          }
        }
      } finally { await reader.cancel().catch(()=>{}); }
    } catch (error) {
      if (signal.aborted) return;
      console.warn("Tracking stream reconnecting");
    }
    await sleep(1500);
  }
}
async function ping(point) {
  if (!session) return;
  riderPoint = point;
  await api(`/api/riders/${session.rider.id}/location`, { method:"POST", token:session.rider.token,
    body: {lat:point.latitude,lng:point.longitude} });
}
async function refreshPlan() {
  plan = await api(`/api/riders/${session.rider.id}/route`, { token:session.rider.token });
  render();
}
async function start() {
  controllers.forEach(c=>c.abort()); controllers=[]; clearInterval(heartbeat);
  snapshots.clear();acceptedTimes.clear();plan=null;riderPoint=initial;session=null;phase=0;
  $("support-order").replaceChildren();$("answer").textContent="Choose an order to ask a question.";
  notice("Creating evaluation actors and orders…");
  const {riders:[rider],restaurants:[restaurant],customers} = await api("/api/eval/actors", {method:"POST",
    body:{riders:1,restaurants:1,customers:2,near:{lat:initial.latitude,lng:initial.longitude},rider_capacity:2}});
  const {items}=await api(`/api/restaurants/${restaurant.id}/menu`,{token:restaurant.token});
  session={rider,restaurant,orders:[]};
  // Both delivery points are on the same route, with a shared pickup.
  for (let i=0;i<2;i++) {
    const customer=customers[i], dropoff={latitude:initial.latitude+.009+i*.002,longitude:initial.longitude+.011+i*.002};
    const order=await api("/api/orders",{method:"POST",token:customer.token,headers:{"Idempotency-Key":crypto.randomUUID()},
      body:{restaurant_id:restaurant.id,delivery_location:dropoff,items:[{menu_item_id:items[0].id,quantity:1}]}});
    const entry={...order,customer,dropoff};
    session.orders.push(entry);
    const option=element("option",`Order ${i+1} · ${short(order.id)}`);option.value=order.id;$("support-order").append(option);
    const controller=new AbortController();controllers.push(controller);void track(entry,controller.signal);
  }
  await ping(initial);
  heartbeat=setInterval(()=>{if(session&&phase!==4)void ping(riderPoint).catch(()=>notice("Rider heartbeat failed; check API",true));},5000);
  phase=1; notice("Two unpaid orders created. Pay and prepare them to trigger asynchronous dispatch.");
}
async function mockPay(order) {
  // The evaluator signs this exact mock webhook. This key is deliberately
  // public by contract; this browser never receives the private JWT/DB secrets.
  const body=JSON.stringify({id:crypto.randomUUID(),type:"payment.succeeded",data:{order_id:order.id,amount:order.total}});
  const t=Math.floor(Date.now()/1000), encoder=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",encoder.encode("whsec_aiopen_r2_test"),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const hmac=Array.from(new Uint8Array(await crypto.subtle.sign("HMAC",key,encoder.encode(`${t}.${body}`))),b=>b.toString(16).padStart(2,"0")).join("");
  await api("/api/payments/webhook",{method:"POST",body,headers:{"X-Signature":`t=${t},v1=${hmac}`}});
}
const change=(id,token,status)=>api(`/api/orders/${id}/status`,{method:"POST",token,body:{status}});
async function prepare() {
  notice("Signing mock payments and preparing both orders…");
  for(const order of session.orders) {
    const current=await api(`/api/orders/${order.id}`,{token:order.customer.token});
    if(current.payment_status!=="SUCCEEDED") await mockPay(order);
    if(current.status==="PLACED") await change(order.id,session.restaurant.token,"ACCEPTED");
    if(["PLACED","ACCEPTED"].includes(current.status)) { order.readyAt=performance.now();await change(order.id,session.restaurant.token,"READY"); }
  }
  phase=2;notice("Both orders are READY. The dispatch worker will create the offers.");
}
async function accept() {
  notice("Waiting for rider offers…");
  const ids=new Set(session.orders.map(o=>o.id));
  const until=performance.now()+75000;
  while(performance.now()<until) {
    const {offers}=await api(`/api/riders/${session.rider.id}/offers`,{token:session.rider.token});
    for(const offer of offers.filter(o=>ids.has(o.order_id))) {
      try {
        await api(`/api/riders/${session.rider.id}/offers/${offer.offer_id}/accept`,{method:"POST",token:session.rider.token});
      } catch (error) {
        if (error.message.startsWith("409 ")) continue; // Expired while being accepted.
        throw error;
      }
      const order=session.orders.find(o=>o.id===offer.order_id);
      if(order.readyAt) acceptedTimes.set(order.id,performance.now()-order.readyAt);
    }
    await refreshPlan();
    if(plan.order_count===2) {phase=3;notice("Both orders accepted. The rider route is generated from the backend.");return;}
    await sleep(400);
  }
  throw new Error("Offers not available yet. Retry acceptance or inspect the live API.");
}
async function drive() {
  notice("Sending live rider pings and following the planned pickup/dropoff sequence…");
  for(let i=0;i<4;i++) {
    await refreshPlan();
    const stop=plan?.route?.stops?.[0];
    if(!stop) break;
    if(!session.orders.some(o=>o.id===stop.order_id)) throw new Error("Unexpected order in route; run demo in isolation.");
    const from=riderPoint;
    for(let step=1;step<=2;step++) {
      await sleep(2500);
      await ping({latitude:from.latitude+(stop.latitude-from.latitude)*step/2,longitude:from.longitude+(stop.longitude-from.longitude)*step/2});
    }
    await change(stop.order_id,session.rider.token,stop.action==="PICKUP"?"PICKED_UP":"DELIVERED");
  }
  await refreshPlan();
  const checks=await Promise.all(session.orders.map(o=>api(`/api/orders/${o.id}`,{token:o.customer.token})));
  if(checks.every(o=>o.status==="DELIVERED")) {
    for (const order of checks) snapshots.set(order.id, {...snapshots.get(order.id), status: order.status, payment_status: order.payment_status, eta_minutes: null});
    phase=4;clearInterval(heartbeat);notice("Both deliveries confirmed by the order API. You can ask support or start another demo.");}
  else throw new Error("Route not complete; retry Drive planned route.");
}
async function ask(question) {
  const order=session?.orders.find(o=>o.id===$("support-order").value);
  if(!order)return;
  for(const id of ["where","late"])$(id).disabled=true;
  $("answer").textContent="Reading the selected order…";
  try {
    const result=await api("/api/support/ask",{method:"POST",token:order.customer.token,body:{order_id:order.id,question}});
    $("answer").textContent=result.answer;
    $("support-mode").textContent=`${result.mode} · ${result.tool}`;
  }catch(error){$("answer").textContent=error.message;}finally{controlState();}
}
async function refreshHealth() {
  try {
    await api("/ready");$("health").className="health ok";$("health").lastChild.textContent=" API ready";
    policy=await api("/api/eval/dispatch-policy");
    $("batch-badge").textContent=policy.route_batching?"Route batching enabled":"Nearest-first";
    $("surge-badge").textContent=policy.surge_dispatch?"Surge enabled":"Surge disabled";
    const sample=policy.surge_sample;
    $("surge-content").textContent=!sample?"No worker sample yet.":sample.zones.length===0?
      "No queued orders in the current worker sample.":sample.zones.slice(0,3).map(z=>`${z.demand} waiting · ${z.free_slots} free slots · ${z.search_radius_km} km search`).join("\n");
  }catch{$("health").className="health bad";$("health").lastChild.textContent=" API unavailable";}
}
$("start").addEventListener("click",()=>action(start));
$("prepare").addEventListener("click",()=>action(prepare));
$("accept").addEventListener("click",()=>action(accept));
$("drive").addEventListener("click",()=>action(drive));
$("where").addEventListener("click",()=>ask("Where is my order?"));
$("late").addEventListener("click",()=>ask("Why is it late?"));
window.addEventListener("resize",drawMap);
window.addEventListener("pagehide",()=>{controllers.forEach(c=>c.abort());clearInterval(heartbeat);});
controlState();render();void refreshHealth();setInterval(refreshHealth,3000);
