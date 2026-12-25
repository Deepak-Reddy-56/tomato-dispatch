// Render real coordinates in a stable, aspect-correct schematic; deliberately
// no invented road geometry, map tiles, routing service or tracking pixels.
export function drawRoute(canvas, { origin, rider, orders = [], stops = [], delivered = new Set() }) {
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#e9eee7";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "#d8e0d6";
  ctx.lineWidth = 1;
  for (let x = 12; x < width; x += 28) {
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, height); ctx.stroke();
  }
  for (let y = 12; y < height; y += 28) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(width, y); ctx.stroke();
  }
  if (!origin) return;

  const points = [origin, ...orders.map(o => o.dropoff), ...stops];
  const longitudeScale = Math.cos(origin.latitude * Math.PI / 180);
  const projected = p => ({ x: p.longitude * longitudeScale, y: p.latitude });
  const bounds = points.map(projected);
  const xs = bounds.map(p => p.x), ys = bounds.map(p => p.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const margin = Math.min(width * .15, 75);
  const drawingWidth = Math.max(10, width - margin * 2), drawingHeight = Math.max(10, height - 120);
  const factor = Math.min(drawingWidth / Math.max(maxX - minX, .003), drawingHeight / Math.max(maxY - minY, .003));
  const centerX = (minX + maxX) / 2, centerY = (minY + maxY) / 2;
  const xy = p => {
    const q = projected(p);
    return [width / 2 + (q.x - centerX) * factor, height / 2 - (q.y - centerY) * factor];
  };

  if (rider && stops.length) {
    ctx.beginPath();
    ctx.moveTo(...xy(rider));
    for (const stop of stops) ctx.lineTo(...xy(stop));
    ctx.strokeStyle = "#ffffff"; ctx.lineWidth = 7; ctx.lineJoin = "round"; ctx.lineCap = "round"; ctx.stroke();
    ctx.strokeStyle = "#28754f"; ctx.lineWidth = 3; ctx.setLineDash([8, 5]); ctx.stroke(); ctx.setLineDash([]);
  }

  function marker(point, color, label, labelBelow = false, radius = 8) {
    const [x, y] = xy(point);
    ctx.beginPath(); ctx.arc(x, y, radius, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
    ctx.strokeStyle = "#fff"; ctx.lineWidth = 2.5; ctx.stroke();
    ctx.font = "650 11px system-ui"; ctx.textAlign = "center";
    const labelWidth = Math.min(width - 12, ctx.measureText(label).width + 14);
    const labelX = Math.max(labelWidth / 2 + 4, Math.min(width - labelWidth / 2 - 4, x));
    const labelY = labelBelow ? y + 22 : y - 19;
    ctx.fillStyle = "#fff"; ctx.fillRect(labelX - labelWidth / 2, labelY - 11, labelWidth, 18);
    ctx.fillStyle = "#283d2f"; ctx.fillText(label, labelX, labelY + 1);
  }
  marker(origin, "#cc432e", "Pickup", true);
  orders.forEach((order, index) => {
    marker(order.dropoff, delivered.has(order.id) ? "#8a9e91" : "#2555a9",
      delivered.has(order.id) ? `Drop ${index + 1} ✓` : `Drop ${index + 1}`, index === 0);
  });
  if (rider) {
    const [x, y] = xy(rider);
    ctx.beginPath(); ctx.arc(x, y, 15, 0, 2 * Math.PI); ctx.fillStyle = "#21674725"; ctx.fill();
    marker(rider, "#216747", "Rider", false, 10);
  }
}
