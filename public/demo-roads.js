// Offline road replay for the synthetic control room only.
// Backend dispatch/ETA and real authenticated location ingestion never depend on it.
import { roadFixtures } from "./demo-roads-data.js";
import { pathLength, pointAlongPath } from "./route-map.js";

const point = ([longitude, latitude]) => ({ latitude, longitude });
const equal = (a, b) => Math.abs(a.latitude - b.latitude) < 1e-9 &&
  Math.abs(a.longitude - b.longitude) < 1e-9;
const append = (path, next) => {
  for (const p of next) if (!path.length || !equal(path.at(-1), p)) path.push(p);
  return path;
};

export const demoZones = roadFixtures.map(({ name, nodes, edges }) => {
  const locations = nodes.map(point);
  const legs = edges.map(([from, to, coordinates]) => ({ from, to, points: coordinates.map(point) }));
  return { name, locations, legs, origin: locations[3], starts: locations.slice(0, 3), dropoffs: locations.slice(4) };
});

export function chooseDemoZone(previousName, random = Math.random) {
  const available = demoZones.filter(zone => zone.name !== previousName);
  return available[Math.min(available.length - 1, Math.floor(random() * available.length))];
}

// Keep the fleet visibly separated and locally dispatchable. Each zone has
// its own restaurant and rider. Prefer fresh zones across consecutive runs.
export function chooseFleetZones(count, previousNames = [], random = Math.random) {
  const candidates = [];
  const visit = (index, selected) => {
    if (selected.length === count) { candidates.push(selected); return; }
    for (let i = index; i < demoZones.length; i++) {
      const zone = demoZones[i];
      if (selected.every(other => pathLength([other.origin, zone.origin]) >= 6)) {
        visit(i + 1, [...selected, zone]);
      }
    }
  };
  visit(0, []);
  if (!candidates.length) throw new Error("No separated demo zones available.");
  const fresh = zones => zones.filter(zone => !previousNames.includes(zone.name)).length;
  const best = Math.max(...candidates.map(fresh));
  const available = candidates.filter(zones => fresh(zones) === best);
  return available[Math.min(available.length - 1, Math.floor(random() * available.length))];
}

// Spread two-order runs across the available delivery corridor rather than
// putting the two pins on adjacent doorsteps. Larger batches remain nearby.
export function demoDropoffs(zone, count) {
  if (count < 1 || count > zone.dropoffs.length) throw new Error("Unsupported demo order count.");
  if (count === 1) return [zone.dropoffs[0]];
  return Array.from({ length: count }, (_, index) =>
    zone.dropoffs[Math.round(index * (zone.dropoffs.length - 1) / (count - 1))]);
}

function betweenNodes(zone, from, to) {
  const result = [zone.locations[from]];
  for (let i = from; i !== to;) {
    const next = i + Math.sign(to - i);
    const leg = zone.legs.find(edge => edge.from === i && edge.to === next);
    if (!leg) throw new Error("Demo road fixture is missing a directed leg.");
    append(result, leg.points);
    i = next;
  }
  return result;
}

// A retry can start at a previously acknowledged point inside a road segment.
// Locate that point on the recorded directed geometry, not on a straight line.
function isOnSegment(p, a, b) {
  const dx = b.longitude - a.longitude, dy = b.latitude - a.latitude;
  const length2 = dx * dx + dy * dy;
  if (!length2) return equal(p, a);
  const t = ((p.longitude - a.longitude) * dx + (p.latitude - a.latitude) * dy) / length2;
  if (t < -1e-7 || t > 1 + 1e-7) return false;
  return equal(p, { latitude: a.latitude + dy * t, longitude: a.longitude + dx * t });
}

export function roadPath(zone, from, to) {
  if (!from || !to) throw new Error("Demo road route is missing a location.");
  const end = zone.locations.findIndex(location => equal(location, to));
  if (end < 0) throw new Error("Stop lies outside the selected demo road fixture.");
  const start = zone.locations.findIndex(location => equal(location, from));
  if (start >= 0) return betweenNodes(zone, start, end);

  let best = null, bestLength = Infinity;
  for (const leg of zone.legs) {
    for (let i = 1; i < leg.points.length; i++) {
      if (!isOnSegment(from, leg.points[i - 1], leg.points[i])) continue;
      const candidate = append(append([from], leg.points.slice(i)), betweenNodes(zone, leg.to, end));
      const length = pathLength(candidate);
      if (length < bestLength) { best = candidate; bestLength = length; }
    }
  }
  if (!best) throw new Error("Rider is outside the recorded road network. Retry with a new demo session.");
  return best;
}

export function roadRoute(zone, from, stops) {
  const route = [from];
  for (const stop of stops) append(route, roadPath(zone, route.at(-1), stop));
  return route;
}

// Split by travelled distance, preserving every road vertex between samples.
// Callers submit only the final point of each chunk, then animate that
// acknowledged interval along the complete chunk (including bends).
export function splitRoadPath(path, count) {
  if (path.length < 2 || !pathLength(path)) return [path];
  const total = pathLength(path);
  const chunks = [];
  let index = 1, travelled = 0, chunk = [path[0]];
  for (let step = 1; step <= count; step++) {
    const target = total * step / count;
    while (index < path.length) {
      const next = travelled + pathLength([path[index - 1], path[index]]);
      if (next >= target - 1e-10) break;
      append(chunk, [path[index]]);
      travelled = next;
      index++;
    }
    const end = step === count ? path.at(-1) : pointAlongPath(path, step / count);
    append(chunk, [end]);
    chunks.push(chunk);
    chunk = [end];
  }
  return chunks;
}
