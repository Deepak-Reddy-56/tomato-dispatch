// Browser end-to-end smoke against a disposable local Compose stack only.
// The regular API smoke already verifies its TLS CA independently. Browser
// certificate bypass is restricted to this loopback test origin.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import sharp from "sharp";
import { demoZones, roadPath } from "../public/demo-roads.js";
import { pathLength } from "../public/route-map.js";

if (process.env.CONFIRM_DEMO_UI_TEST !== "true") {
  throw new Error("Set CONFIRM_DEMO_UI_TEST=true for a disposable loopback stack.");
}
const base = new URL(process.env.EVAL_BASE_URL ?? "https://localhost");
if (!["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) || base.protocol !== "https:"
  || base.username || base.password || base.pathname !== "/" || base.search || base.hash) {
  throw new Error("The browser smoke is restricted to a disposable loopback URL.");
}
if (process.env.COMPOSE_PROJECT_NAME !== "tomato-ci")
  throw new Error("Use the disposable tomato-ci project");
const email = "demo-admin-" + randomUUID() + "@example.test";
const password = "Disposable-" + randomUUID();
function adminCli(name, input) {
  return JSON.parse(execFileSync("docker", [
    "compose", "-f", "compose.azure.yaml", "-p", "tomato-ci", "exec", "-T",
    "api", "node", "dist/modules/accounts/" + name + "Cli.js",
  ], { input: JSON.stringify(input), encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] }));
}
adminCli("provision", { email, password, role: "admin", display_name: "Demo fixture admin" });
const { enrollment_code: enrollmentCode } = adminCli("enrollment", { email, mode: "enroll" });
const screenshotDir = process.env.DEMO_SCREENSHOT_DIR;
if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  ...(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE } : {}),
});
try {
  const context = await browser.newContext({ ignoreHTTPSErrors: base.protocol === "https:", viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const failures = [];
  let roadPings = 0, routingRequests = 0;
  const zonesSeen = new Set(), actorZones = [], riderZones = new Map();
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.hostname === "routing.openstreetmap.de" || url.hostname === "router.project-osrm.org") routingRequests++;
    if (request.method() !== "POST") return;
    if (url.pathname === "/api/eval/actors") {
      const payload = request.postDataJSON();
      const { near } = payload;
      const zone = demoZones.find(zone => zone.origin.latitude === near.lat && zone.origin.longitude === near.lng);
      if (payload.riders !== 1 || payload.restaurants !== 1) failures.push("Every demo zone must have one rider and one restaurant");
      if (!zone) failures.push("Demo pickup is not on a recorded road fixture");
      else { zonesSeen.add(zone.name); actorZones.push(zone); }
    } else if (/^\/api\/riders\/[^/]+\/location$/.test(url.pathname)) {
      try {
        const { lat, lng } = request.postDataJSON();
        const riderId = url.pathname.split("/")[3];
        const point = { latitude: lat, longitude: lng };
        let zone = riderZones.get(riderId);
        if (!zone) {
          zone = actorZones.find(candidate => {
            try { roadPath(candidate, point, candidate.origin); return true; } catch { return false; }
          });
          if (!zone) throw new Error("Rider is not inside a created zone");
          riderZones.set(riderId, zone);
        }
        roadPath(zone, point, zone.origin);
        roadPings++;
      } catch (error) { failures.push("Synthetic ping is not on a recorded road: " + error.message); }
    }
  });
  page.on("pageerror", error => failures.push(error.message));
  // Never consume community tile capacity from CI. A valid image exercises
  // the successful street layer; the next session exercises outage fallback.
  const fixtureTile = await sharp({ create: { width: 256, height: 256, channels: 3, background: "#e2eadf" } }).png().toBuffer();
  let tileRequests = 0, rejectTiles = false, riderSpriteLoaded = false;
  await page.route("https://tile.openstreetmap.org/**", async route => {
    tileRequests++;
    assert.match(route.request().url(), /\/\d+\/\d+\/\d+\.png$/);
    if (rejectTiles) await route.abort();
    else await route.fulfill({ status: 200, contentType: "image/png", body: fixtureTile });
  });
  page.on("response", response => {
    if (response.url().endsWith("/demo/rider-marker.webp") && response.status() === 200 &&
        response.headers()["content-type"]?.includes("image/webp")) riderSpriteLoaded = true;
  });
  const noOverflow = async () => {
    const width = await page.evaluate(() => ({
      viewport: document.documentElement.clientWidth,
      content: document.documentElement.scrollWidth,
    }));
    assert.ok(width.content <= width.viewport + 1, `Horizontal overflow: ${width.content} > ${width.viewport}`);
  };
  const shot = async name => { if (screenshotDir) await page.screenshot({ path: join(screenshotDir, name), fullPage: true }); };

  // A fresh browser must see login, not the demo. Exercise the real admin
  // passkey flow rather than bypassing it with a test-only authentication hook.
  await page.goto(base.href, { waitUntil: "domcontentloaded" });
  assert.equal(new URL(page.url()).pathname, "/app/");
  await page.getByRole("button", { name: "Sign in", exact: true }).waitFor();
  assert.equal((await context.request.get(base.href + "demo/app.js", { maxRedirects: 0 })).status(), 401);
  await page.goto(base.href + "live-demo");
  assert.equal(new URL(page.url()).pathname, "/app/login");
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } });
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByLabel("Enrollment code").fill(enrollmentCode);
  assert.equal((await context.request.get(base.href + "live-demo", { maxRedirects: 0 })).status(), 302);
  await page.getByRole("button", { name: "Create passkey" }).click();
  await page.waitForURL("**/app/admin", { timeout: 20000 });
  await page.getByRole("link", { name: "Open live demo" }).click();
  await page.waitForURL("**/live-demo");
  for (const asset of ["app.js", "client.js", "route-map.js", "preview.png", "style.css"]) {
    const response = await context.request.get(base.href + "demo/" + asset);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()["cache-control"], "no-store");
  }
  await page.getByText("API ready", { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(await page.title(), "Tomato Live — Dispatch control room");
  await page.getByRole("button", { name: "Run demo" }).waitFor();
  assert.ok(await page.getByText("No orders yet", { exact: true }).isVisible());
  assert.ok(await page.getByRole("button", { name: "Pay & prepare" }).isDisabled());
  await noOverflow();
  await shot("desktop-initial.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow();
  await shot("mobile-initial.png");
  assert.equal(tileRequests, 0, "Do not request map tiles before a session starts");
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Exercise manual controls to inspect a genuinely assigned route before
  // driving. The single-click Run demo action reuses the same phases.
  assert.equal(await page.locator("#scenario").inputValue(), "fleet", "Walkthrough defaults to the separated fleet");
  await page.locator("#scenario").selectOption("pair");
  await page.getByRole("button", { name: "Create orders" }).click();
  await page.getByText("2 unpaid orders created.", { exact: false }).waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Pay & prepare" }).click();
  await page.getByText("Orders are READY.", { exact: false }).waitFor({ timeout: 30000 });
  await page.getByRole("button", { name: "Accept offers" }).click();
  await page.getByText("All orders accepted.", { exact: false }).waitFor({ timeout: 85000 });
  await page.waitForFunction(() => document.getElementById("metric-capacity").textContent === "2 / 2", null, { timeout: 20000 });
  assert.equal(await page.locator("#stops li").count(), 4);
  assert.match(await page.locator("#route-distance").innerText(), /km$/);
  await page.getByText("Street map · confirmed coordinates", { exact: true }).waitFor({ timeout: 15000 });
  assert.ok(tileRequests > 0 && tileRequests < 48);
  assert.ok(riderSpriteLoaded, "Same-origin 3D rider image was served");
  assert.match(await page.locator("#road-replay").innerText(), /recorded road geometry/);
  assert.ok(await page.getByRole("link", { name: "Road data © OpenStreetMap contributors", exact: true }).isVisible());
  assert.ok(await page.getByRole("button", { name: "Hide street map" }).isVisible());
  assert.ok(await page.getByRole("link", { name: "© OpenStreetMap contributors", exact: true }).isVisible());
  // Tiles are optional for tracking, so hiding them must keep the demo active.
  await page.getByRole("button", { name: "Hide street map" }).click();
  assert.ok(await page.getByText("Geographic preview · street map off", { exact: true }).isVisible());
  await shot("desktop-assigned.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow();
  await shot("mobile-assigned.png");
  await page.setViewportSize({ width: 1440, height: 1000 });

  // Resume demo runs all remaining legal stages using the backend route.
  await page.getByRole("button", { name: "Resume demo" }).click();
  await page.getByText("All deliveries confirmed by the order API.", { exact: false }).waitFor({ timeout: 90000 });
  assert.equal(await page.locator("#metric-delivered").innerText(), "2");
  assert.equal(await page.locator("#metric-capacity").innerText(), "0 / 2");
  assert.equal(await page.locator("#results-state").innerText(), "Verified");
  assert.equal(await page.locator("#result-assigned").innerText(), "2 / 2");
  assert.equal(await page.locator("#result-delivered").innerText(), "2 / 2");
  assert.equal(await page.locator("#result-load").innerText(), "2 / 2");
  await page.getByRole("button", { name: "Where is my order?" }).click();
  await page.waitForFunction(() => /get_order_status/.test(document.getElementById("support-mode").textContent), null, { timeout: 20000 });
  assert.match(await page.locator("#support-mode").innerText(), /Local|Model/);
  assert.ok((await page.locator("#answer").innerText()).length > 10);
  await page.getByText("Demo data & usage notice", { exact: true }).click();
  assert.ok(await page.getByText("This is an engineering evaluation", { exact: false }).isVisible());
  await noOverflow();
  await shot("desktop-complete.png");
  await page.locator("#scenario").selectOption("fleet");
  rejectTiles = true;
  await page.getByRole("button", { name: "Show street map" }).click();
  await page.getByRole("button", { name: "Run demo" }).click();
  await page.getByText("Street tiles partly unavailable", { exact: false }).waitFor({ timeout: 30000 });
  await page.waitForFunction(() => document.getElementById("result-assigned").textContent === "6 / 6", null, { timeout: 90000 });
  assert.equal(await page.locator("#rider-focus .rider-choice").count(), 3);
  assert.equal(await page.locator("#orders .order-group").count(), 3);
  assert.equal(await page.locator("#map-title").innerText(), "Bengaluru · fleet overview");
  await shot("fleet-overview.png");
  const focus = page.locator("#rider-focus .rider-choice").first();
  const area = await focus.locator(".rider-area").innerText();
  await focus.click();
  assert.equal(await focus.getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator("#map-title").innerText(), area + " · live route");
  await shot("fleet-rider-focus.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow();
  await shot("fleet-mobile-focus.png");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "All zones", exact: true }).click();
  assert.equal(await page.locator("#map-title").innerText(), "Bengaluru · fleet overview");
  await page.waitForFunction(() => document.getElementById("metric-delivered").textContent === "6", null, { timeout: 150000 });
  await page.getByText("All deliveries confirmed by the order API.", { exact: false }).waitFor({ timeout: 20000 });
  assert.equal(await page.locator("#metric-delivered").innerText(), "6");
  assert.equal(await page.locator("#metric-capacity").innerText(), "0 / 6");
  assert.match(await page.locator("#rider-identity").innerText(), /3 simulated riders/);
  assert.equal(await page.locator("#results-state").innerText(), "Verified");
  assert.equal(await page.locator("#result-assigned").innerText(), "6 / 6");
  assert.equal(await page.locator("#result-delivered").innerText(), "6 / 6");
  assert.equal(await page.locator("#result-load").innerText(), "2 / 2");
  assert.equal(await page.locator("#delivery-progress").getAttribute("value"), "6");
  assert.equal(actorZones.length, 4, "Pair uses one location; fleet uses three");
  assert.equal(riderZones.size, 4);
  const fleetZones = actorZones.slice(1);
  for (const a of fleetZones) for (const b of fleetZones) {
    if (a !== b) assert.ok(pathLength([a.origin, b.origin]) >= 6, "Fleet zones must be visibly separated");
  }
  await noOverflow();
  assert.ok(roadPings > 15, "Demo sent multiple road-following pings");
  assert.equal(zonesSeen.size, 4, "Fleet selects three fresh locations after the pair scenario");
  assert.equal(routingRequests, 0, "Road replay is offline; no external routing requests");
  assert.deepEqual(failures, []);
  console.log(JSON.stringify({ result: "passed", orders: 8, delivered: 8, mobile_width: 390, road_pings: roadPings, zones: zonesSeen.size, browser_errors: failures.length }));
} finally {
  await browser.close();
}
