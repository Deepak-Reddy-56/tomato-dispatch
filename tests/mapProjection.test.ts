import assert from "node:assert/strict";
import { test } from "node:test";
import { project } from "../public/route-map.js";

test("street map overlay matches Web Mercator XYZ tiles and clamps polar latitudes", () => {
  assert.deepEqual(project({ latitude: 0, longitude: 0 }, 0), { x: 128, y: 128 });
  assert.deepEqual(project({ latitude: 0, longitude: 180 }, 1), { x: 512, y: 256 });
  const bengaluru = project({ latitude: 12.97, longitude: 77.59 }, 15);
  assert.ok(bengaluru.x > 0 && bengaluru.y > 0);
  assert.ok(project({ latitude: 13, longitude: 77.59 }, 15).y < bengaluru.y);
  assert.ok(Math.abs(project({ latitude: 90, longitude: 0 }, 0).y) < 0.0001);
});
