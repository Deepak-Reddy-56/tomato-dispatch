import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseDemoZone, chooseFleetZones, demoDropoffs, demoZones, roadPath, roadRoute, splitRoadPath } from "../public/demo-roads.js";
import { pathLength, pointAlongPath } from "../public/route-map.js";
import { compatibleRouteBatch } from "../src/modules/dispatch/routePlanner.js";

test("all demo fixtures contain connected directed road legs and support every stop", () => {
  assert.ok(demoZones.length >= 5);
  for (const zone of demoZones) {
    assert.equal(zone.starts.length, 3);
    assert.equal(zone.dropoffs.length, 6);
    for (const leg of zone.legs) {
      assert.deepEqual(leg.points[0], zone.locations[leg.from]);
      assert.deepEqual(leg.points.at(-1), zone.locations[leg.to]);
      assert.ok(pathLength(leg.points) > 0);
    }
    for (const from of zone.locations) for (const to of zone.locations) {
      const path = roadPath(zone, from, to);
      assert.deepEqual(path[0], from);
      assert.deepEqual(path.at(-1), to);
      const chunks = splitRoadPath(path, 3);
      assert.deepEqual(chunks[0][0], from);
      assert.deepEqual(chunks.at(-1).at(-1), to);
      for (let i = 1; i < chunks.length; i++) assert.deepEqual(chunks[i - 1].at(-1), chunks[i][0]);
      assert.ok(Math.abs(chunks.reduce((sum, chunk) => sum + pathLength(chunk), 0) - pathLength(path)) < 0.00001);
      // On retry, a confirmed intermediate ping still routes along a recorded edge.
      const mid = chunks[0].at(-1);
      const resumed = roadPath(zone, mid, to);
      assert.deepEqual(resumed[0], mid);
      assert.deepEqual(resumed.at(-1), to);
    }
    const stops = [zone.origin, zone.origin, zone.dropoffs[4], zone.dropoffs[0]];
    const planned = roadRoute(zone, zone.starts[0], stops);
    assert.deepEqual(planned.at(-1), stops.at(-1));
    assert.ok(planned.some(p => p.latitude === zone.origin.latitude && p.longitude === zone.origin.longitude));
    assert.notEqual(chooseDemoZone(zone.name, () => 0).name, zone.name);
  }
});

test("distance interpolation and split chunks retain a sharp road corner", () => {
  const a = { latitude: 12.9, longitude: 77.6 };
  const bend = { latitude: 12.91, longitude: 77.6 };
  const b = { latitude: 12.91, longitude: 77.61 };
  const path = [a, bend, b];
  const actual = pointAlongPath(path, pathLength([a, bend]) / pathLength(path));
  assert.ok(Math.abs(actual.latitude - bend.latitude) < 1e-10);
  assert.equal(actual.longitude, bend.longitude);
  for (const chunk of splitRoadPath(path, 3)) {
    for (let i = 0; i <= 10; i++) {
      const p = pointAlongPath(chunk, i / 10);
      assert.ok(Math.abs(p.longitude - bend.longitude) < 1e-9 || Math.abs(p.latitude - bend.latitude) < 1e-9,
        "Every rendered sample must be on one of the two road segments");
    }
  }
  assert.throws(() => roadPath(demoZones[0], a, { latitude: 0, longitude: 0 }), /outside/);
});

test("real road fixtures preserve the backend batching constraints", () => {
  for (const zone of demoZones) {
    const orders = zone.dropoffs.map((dropoff, index) => ({ id: String(index), pickup: zone.origin, dropoff }));
    for (const start of zone.starts) for (let a = 0; a < 6; a++) for (let b = a + 1; b < 6; b++) {
      assert.ok(compatibleRouteBatch(start, [orders[a]], orders[b]), zone.name);
    }
    for (let excluded = 0; excluded < 6; excluded++) {
      const five = orders.filter((_, i) => i !== excluded);
      assert.ok(compatibleRouteBatch(zone.starts[0], five.slice(0, 4), five[4]), zone.name);
    }
  }
});

test("walkthrough fleet always selects three separate fresh zones when available", () => {
  for (const previous of demoZones) {
    for (const random of [0, .25, .5, .75, .999]) {
      const zones = chooseFleetZones(3, [previous.name], () => random);
      assert.equal(zones.length, 3);
      assert.equal(new Set(zones.map(z => z.name)).size, 3);
      assert.ok(zones.every(z => z.name !== previous.name));
      for (const a of zones) for (const b of zones) {
        if (a !== b) assert.ok(pathLength([a.origin, b.origin]) >= 6);
      }
    }
  }
  const previous = chooseFleetZones(3).map(z => z.name);
  assert.equal(chooseFleetZones(3, previous).length, 3);
});

test("two-order demo uses opposite ends of each delivery corridor and stays batch eligible", () => {
  for (const zone of demoZones) {
    const drops = demoDropoffs(zone, 2);
    assert.deepEqual(drops, [zone.dropoffs[0], zone.dropoffs.at(-1)]);
    assert.ok(pathLength(drops) > .5);
    const orders = drops.map((dropoff, i) => ({ id: String(i), pickup: zone.origin, dropoff }));
    assert.ok(compatibleRouteBatch(zone.starts[0], [orders[0]], orders[1]));
    assert.equal(new Set(demoDropoffs(zone, 5)).size, 5);
  }
});
