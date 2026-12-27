// Shared lightweight renderer for authenticated tracking and the synthetic
// control room. The synthetic demo defaults to streets; portal users opt in.
// The coordinate overlay and same-origin rider sprite work without tiles.
const TILE = 256;
const MAX_LAT = 85.05112878;
const canvases = new WeakMap();
// Vite bundles the same WebP into the portal; the demo serves it explicitly.
const RIDER_SPRITE = new URL('./rider-marker.webp', import.meta.url).href;

// Geographic segment lengths and distance-based interpolation for road replay.
const radians = degrees => degrees * Math.PI / 180;
function segmentLength(a, b) {
  return 6371 * Math.hypot(radians(b.latitude - a.latitude),
    radians(b.longitude - a.longitude) * Math.cos(radians((a.latitude + b.latitude) / 2)));
}
export function pathLength(points) {
  return points.slice(1).reduce((total, p, i) => total + segmentLength(points[i], p), 0);
}
export function pointAlongPath(points, fraction) {
  if (points.length < 2 || fraction <= 0) return points[0];
  if (fraction >= 1) return points.at(-1);
  let remaining = pathLength(points) * fraction;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], length = segmentLength(a, b);
    if (length > 0 && remaining <= length) {
      const t = remaining / length;
      return { latitude: a.latitude + (b.latitude - a.latitude) * t,
        longitude: a.longitude + (b.longitude - a.longitude) * t };
    }
    remaining -= length;
  }
  return points.at(-1);
}

export function project(point, zoom) {
  const size = TILE * 2 ** zoom;
  const lat = Math.max(-MAX_LAT, Math.min(MAX_LAT, point.latitude)) * Math.PI / 180;
  return { x: (point.longitude + 180) / 360 * size,
    y: (1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2 * size };
}

function viewport(points, width, height) {
  const projected = points.map(point => project(point, 0));
  const xs = projected.map(p => p.x), ys = projected.map(p => p.y);
  const x1 = Math.min(...xs), x2 = Math.max(...xs);
  const y1 = Math.min(...ys), y2 = Math.max(...ys);
  // Tomato runs within one city; the fit uses ordinary Web Mercator bounds.
  const zoom = Math.max(1, Math.min(16, Math.floor(Math.log2(Math.min(
    Math.max(32, width - 100) / Math.max(x2 - x1, 0.0001),
    Math.max(32, height - 140) / Math.max(y2 - y1, 0.0001),
  )))));
  const factor = 2 ** zoom;
  return { zoom, left: (x1 + x2) / 2 * factor - width / 2,
    top: (y1 + y2) / 2 * factor - height / 2 };
}

function schedule(canvas, state) {
  if (!canvas.isConnected || state.frame) return;
  state.frame = requestAnimationFrame(() => {
    state.frame = 0;
    if (canvas.isConnected && state.last) drawRoute(canvas, state.last);
  });
}

// Display transitions only between two acknowledged samples, never predict
// future location. Reduced-motion users get the exact new sample immediately.
function animatedPosition(canvas, state, key, point, motionPath) {
  const now = performance.now();
  const previous = state.markers.get(key);
  if (!previous || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const delta = previous ? point.longitude - previous.to.longitude : 0;
    state.markers.set(key, { from: point, to: point, at: now,
      facing: Math.abs(delta) > 0.000005 ? Math.sign(delta) : (previous?.facing ?? 1) });
    return point;
  }
  const t = Math.min(1, (now - previous.at) / (previous.duration ?? 650));
  const current = previous.path ? pointAlongPath(previous.path, t) :
    { latitude: previous.from.latitude + (previous.to.latitude - previous.from.latitude) * t,
      longitude: previous.from.longitude + (previous.to.longitude - previous.from.longitude) * t };
  if (previous.path && t < 1) {
    const ahead = pointAlongPath(previous.path, Math.min(1, t + .02));
    const delta = ahead.longitude - current.longitude;
    if (Math.abs(delta) > 0.000001) previous.facing = Math.sign(delta);
  }
  if (previous.to.latitude !== point.latitude || previous.to.longitude !== point.longitude) {
    // The original sprite faces right; mirror only for a meaningful
    // confirmed east/west displacement, never spin the upright figurine.
    const delta = point.longitude - previous.to.longitude;
    // Synthetic demo provides a known road segment only after its endpoint
    // has been acknowledged. For actual GPS, retain the original interpolation.
    const path = motionPath?.length > 1 ? motionPath : null;
    state.markers.set(key, { from: path ? path[0] : current, to: point, at: now,
      path, duration: path ? 2000 : 650,
      facing: Math.abs(delta) > 0.000005 ? Math.sign(delta) : previous.facing });
    schedule(canvas, state);
  } else if (t < 1) schedule(canvas, state);
  return current;
}

function drawTiles(ctx, width, height, view, state, canvas) {
  const { zoom, left, top } = view;
  const count = 2 ** zoom;
  const visible = new Set();
  let loaded = 0, total = 0, failed = 0;
  for (let y = Math.floor(top / TILE); y <= Math.floor((top + height - 1) / TILE); y++) {
    if (y < 0 || y >= count) continue;
    for (let x = Math.floor(left / TILE); x <= Math.floor((left + width - 1) / TILE); x++) {
      const wrapped = ((x % count) + count) % count;
      const key = `${zoom}/${wrapped}/${y}`;
      visible.add(key); total++;
      let tile = state.tiles.get(key);
      if (!tile) {
        const image = new Image();
        // The site's global policy remains no-referrer. Only this public
        // tile request sends the site origin, as required by OSM's policy.
        image.referrerPolicy = "strict-origin-when-cross-origin";
        tile = { image, status: "loading" };
        state.tiles.set(key, tile);
        const complete = status => {
          tile.status = status;
          if (state.last?.streetMap) schedule(canvas, state);
        };
        image.onload = () => complete("loaded");
        image.onerror = () => complete("failed");
        image.src = `https://tile.openstreetmap.org/${key}.png`;
      }
      if (tile.status === "loaded") {
        ctx.drawImage(tile.image, x * TILE - left, y * TILE - top, TILE + .5, TILE + .5);
        loaded++;
      } else if (tile.status === "failed") failed++;
    }
  }
  // Keep a bounded in-memory working set; ordinary HTTP caching is respected.
  for (const key of state.tiles.keys()) {
    if (state.tiles.size <= 48) break;
    if (!visible.has(key)) state.tiles.delete(key);
  }
  return failed ? "Street tiles partly unavailable; live coordinates remain visible."
    : loaded === total && total ? "Street map · confirmed coordinates"
    : "Loading street map…";
}

export function drawRoute(canvas, options) {
  const { origin, origins = [], extentPoints = [], overview = false, rider, riders = [], orders = [], stops = [], roadPaths = [], motionPaths = {}, delivered = new Set(), streetMap = false, onMapStatus, sessionKey } = options;
  let state = canvases.get(canvas);
  if (!state) { state = { tiles: new Map(), markers: new Map(), last: null, frame: 0 }; canvases.set(canvas, state); }
  if (state.sessionKey !== sessionKey) {
    // Never animate a new simulation's rider from a previous session's GPS.
    // Failed tile requests also do not carry over to a newly created session.
    state.tiles.clear();
    state.markers.clear();
    state.sessionKey = sessionKey;
  }
  state.last = options;
  const width = Math.max(1, canvas.clientWidth), height = Math.max(1, canvas.clientHeight);
  if (width < 2 || height < 2) return;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#e9eee7";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "#d8e0d6"; ctx.lineWidth = 1;
  for (let x = 12; x < width; x += 28) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
  }
  for (let y = 12; y < height; y += 28) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
  }
  const points = [origin, ...origins, ...extentPoints, rider, ...riders.map(r => r.point), ...orders.map(o => o.dropoff), ...stops, ...roadPaths.flatMap(p => p.points), ...Object.values(motionPaths).flat()].filter(Boolean);
  if (!points.length) {
    onMapStatus?.(streetMap ? "Street map loads when the demo starts" : "Geographic preview · street map off");
    return;
  }
  // Keep the view stable as riders move inside the city/route envelope.
  const view = viewport(points, width, height);
  if (streetMap) onMapStatus?.(drawTiles(ctx, width, height, view, state, canvas));
  else onMapStatus?.("Geographic preview · street map off");
  const xy = point => {
    const p = project(point, view.zoom);
    return [p.x - view.left, p.y - view.top];
  };
  for (const { points: path, color } of roadPaths) {
    if (path.length < 2) continue;
    ctx.beginPath(); ctx.moveTo(...xy(path[0]));
    for (const point of path.slice(1)) ctx.lineTo(...xy(point));
    ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 6; ctx.stroke();
    ctx.strokeStyle = color; ctx.lineWidth = 3.5; ctx.stroke();
  }
  if (!roadPaths.length && rider && stops.length) {
    ctx.beginPath(); ctx.moveTo(...xy(rider));
    for (const stop of stops) ctx.lineTo(...xy(stop));
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 6; ctx.lineJoin = "round"; ctx.stroke();
    ctx.strokeStyle = "#28754f"; ctx.lineWidth = 3; ctx.setLineDash([7, 6]); ctx.stroke(); ctx.setLineDash([]);
  }
  const labelBoxes = [];
  function label(x, y, text, below, offset = below ? 26 : -24) {
    ctx.font = "650 11px system-ui"; ctx.textAlign = "center";
    const w = Math.min(width - 12, ctx.measureText(text).width + 14);
    // Fleet dropoffs can be close together. Stagger labels rather than
    // overlapping them or moving geographic markers away from their GPS.
    const preferred = [[0, offset], [w / 2 + 12, offset], [-w / 2 - 12, offset],
      [0, offset + 22], [0, offset - 22], [w + 15, offset + 22], [-w - 15, offset - 22]];
    let box;
    for (const [dx, dy] of preferred) {
      const lx = Math.max(w / 2 + 4, Math.min(width - w / 2 - 4, x + dx));
      const ly = Math.max(13, Math.min(height - 11, y + dy));
      const candidate = { x: lx - w / 2, y: ly - 11, w, h: 18 };
      if (!labelBoxes.some(p => candidate.x < p.x + p.w + 3 && candidate.x + w + 3 > p.x &&
          candidate.y < p.y + p.h + 3 && candidate.y + 21 > p.y)) {
        box = candidate; break;
      }
    }
    // All positions remain visible even when dense labels cannot fit. The
    // list below the map retains the full stop order and rider assignments.
    if (!box) return;
    labelBoxes.push(box);
    ctx.fillStyle = "#fff"; ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.fillStyle = "#283d2f"; ctx.fillText(text, box.x + box.w / 2, box.y + 12);
  }
  function marker(point, color, text, below = false, radius = 8) {
    const [x, y] = xy(point);
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 2.5; ctx.stroke();
    if (text) label(x, y, text, below);
  }
  // Small same-origin original 3D-style figurine. Fall back to the compact
  // vector glyph if the asset is unavailable; GPS and ETA remain independent.
  function scooter(point, text, facing, color) {
    if (!state.sprite) {
      const sprite = new Image();
      state.sprite = { image: sprite, status: "loading" };
      sprite.onload = () => { state.sprite.status = "loaded"; schedule(canvas, state); };
      sprite.onerror = () => { state.sprite.status = "failed"; schedule(canvas, state); };
      sprite.src = RIDER_SPRITE;
    }
    const [x, y] = xy(point);
    if (state.sprite.status === "loaded") {
      const size = overview ? (width < 420 ? 42 : 53) : (width < 420 ? 58 : 70);
      // Ground contact is the geographic coordinate; the figurine is raised
      // above it, keeping its helmet, wheels and delivery box visible.
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = color ?? "#213c3030";
      ctx.beginPath(); ctx.ellipse(0, 0, overview ? 11 : 14, 5, 0, 0, 2 * Math.PI); ctx.fill();
      ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.scale(facing === -1 ? -1 : 1, 1);
      ctx.drawImage(state.sprite.image, -size / 2, -size + 7, size, size);
      ctx.restore();
      label(x, y, text, false, -size + 1);
      return;
    }
    fallbackScooter(point, text, color);
  }
  function fallbackScooter(point, text, color) {
    const [x, y] = xy(point);
    ctx.save(); ctx.translate(x, y);
    ctx.fillStyle = "#21674722"; ctx.beginPath(); ctx.arc(0, 0, 23, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = color ?? "#176448"; ctx.beginPath(); ctx.arc(0, 0, 16, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 2; ctx.stroke();
    for (const wheel of [-7, 7]) {
      ctx.beginPath(); ctx.arc(wheel, 5, 3, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(-7, 5); ctx.lineTo(-3, -1); ctx.lineTo(3, -1);
    ctx.lineTo(7, 5); ctx.moveTo(7, 5); ctx.lineTo(4, -7); ctx.lineTo(1, -7);
    ctx.moveTo(-7, -2); ctx.lineTo(-2, -2); ctx.stroke(); ctx.restore();
    label(x, y, text, false);
  }
  if (origin) marker(origin, "#cc432e", "Pickup", true);
  for (const point of origins) marker(point, "#cc432e", null, false, 4);
  orders.forEach((order, index) => marker(order.dropoff,
    delivered.has(order.id) ? "#8a9e91" : "#2555a9",
    order.label ?? (delivered.has(order.id) ? `Drop ${index + 1} ✓` : `Drop ${index + 1}`), index === 0));
  const visibleRiders = rider ? [{ point: rider, label: "Rider" }] : riders;
  const keys = new Set(visibleRiders.map(marker => marker.key ?? marker.label));
  for (const key of state.markers.keys()) if (!keys.has(key)) state.markers.delete(key);
  visibleRiders.forEach(({ point, label: name, key = name, color }) => {
    const position = animatedPosition(canvas, state, key, point, motionPaths[key]);
    scooter(position, name, state.markers.get(key)?.facing, color);
  });
}
