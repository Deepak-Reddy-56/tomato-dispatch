// Only isolated HTTPS loopback Compose. No real accounts, payments or GPS.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
if (process.env.CONFIRM_PORTAL_UI_TEST !== "true")
  throw new Error("Explicit disposable-stack confirmation required");
const base = new URL(process.env.EVAL_BASE_URL ?? "https://localhost");
if (
  base.protocol !== "https:" ||
  !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) ||
  base.pathname !== "/" ||
  base.username ||
  base.password ||
  base.search ||
  base.hash
)
  throw new Error("Portal smoke is restricted to HTTPS loopback");
if (process.env.COMPOSE_PROJECT_NAME !== "tomato-ci")
  throw new Error("Use the disposable tomato-ci project");
const suffix = randomUUID(),
  password = "Disposable-" + randomUUID();
const emails = Object.fromEntries(
  ["admin", "restaurant", "customer", "rider"].map((role) => [
    role,
    role + "-" + suffix + "@example.test",
  ]),
);
execFileSync(
  "docker",
  [
    "compose",
    "-f",
    "compose.azure.yaml",
    "-p",
    "tomato-ci",
    "exec",
    "-T",
    "api",
    "node",
    "dist/modules/accounts/provisionCli.js",
  ],
  {
    input: JSON.stringify({
      email: emails.admin,
      display_name: "Test admin",
      role: "admin",
      password,
    }),
    stdio: ["pipe", "ignore", "inherit"],
  },
);
const adminEnrollment = JSON.parse(execFileSync("docker", [
  "compose", "-f", "compose.azure.yaml", "-p", "tomato-ci", "exec", "-T", "api",
  "node", "dist/modules/accounts/enrollmentCli.js",
], { input: JSON.stringify({ email: emails.admin, mode: "enroll" }), encoding: "utf8", stdio: ["pipe","pipe","inherit"] }));
const enrollments = { admin: adminEnrollment.enrollment_code };
const browser = await chromium.launch({ headless: true });
const errors = [];
async function createPage(opts = {}) {
  const context = await browser.newContext({
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 960 },
    ...opts,
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  return page;
}
async function virtualAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol: "ctap2", transport: "internal", hasResidentKey: true,
    hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
  } });
}
async function login(page, role, enroll = true) {
  if (role === "admin" && enroll) await virtualAuthenticator(page);
  await page.goto(base.href + "app/login");
  await page.getByLabel("Email", { exact: true }).fill(emails[role]);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  if (role === "admin" && enroll) {
    await page.getByLabel("Enrollment code").fill(enrollments[role]);
    assert.ok(!(await page.context().cookies()).some(cookie => cookie.name === "__Host-tomato_session"));
    await page.getByRole("button", { name: "Create passkey" }).click();
  } else if (role === "admin") {
    await page.getByRole("button", { name: "Verify passkey" }).click();
  }
  await page.waitForURL("**/app/" + role, { timeout: 20000 });
}
async function noOverflow(page, width) {
  await page.setViewportSize({ width, height: 844 });
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <=
        document.documentElement.clientWidth + 1,
    ),
  );
}
try {
  const admin = await createPage();
  await login(admin, "admin");
  const refreshCookie = (await admin.context().cookies()).find(cookie => cookie.name === "__Host-tomato_session");
  assert.ok(refreshCookie?.httpOnly && refreshCookie.secure && refreshCookie.sameSite === "Strict");
  await admin.getByRole("heading", { name: "Operations centre" }).waitFor();
  assert.equal(await admin.getByRole("button", { name: "Open Tomato assistant" }).count(), 0);
  const restaurant = await createPage();
  await restaurant.goto(base.href + "app/login");
  await restaurant.getByRole("button", { name: "Create an account" }).click();
  await restaurant.getByRole("radio", { name: /Restaurant/ }).check();
  await restaurant.getByLabel("Restaurant name").fill("Fresh Kitchen");
  await restaurant.getByLabel("Email", { exact: true }).fill(emails.restaurant);
  await restaurant.getByLabel("Password", { exact: true }).fill(password);
  await restaurant.getByRole("button", { name: "Show password" }).click();
  assert.equal(await restaurant.getByLabel("Password", { exact: true }).getAttribute("type"), "text");
  await restaurant.getByRole("button", { name: "Hide password" }).click();
  assert.equal(await restaurant.getByLabel("Password", { exact: true }).getAttribute("type"), "password");
  await restaurant.getByLabel("I confirm I am 18 years of age or older.").check();
  await restaurant.getByRole("button", { name: "Submit application" }).click();
  await restaurant.getByRole("heading", { name: "Application received." }).waitFor();
  assert.ok(!(await restaurant.context().cookies()).some(cookie => cookie.name === "__Host-tomato_session"));
  await restaurant.getByRole("button", { name: "Back to sign in" }).click();
  await restaurant.getByLabel("Email", { exact: true }).fill(emails.restaurant);
  await restaurant.getByLabel("Password", { exact: true }).fill(password);
  await restaurant.getByRole("button", { name: "Sign in", exact: true }).click();
  await restaurant.getByRole("alert").filter({ hasText: "awaiting administrator approval" }).waitFor();
  await admin.getByRole("link",{name:"Applications",exact:true}).click();
  await admin.locator(".application-row").filter({ hasText: emails.restaurant }).getByRole("button", { name: "Approve" }).click({ timeout: 20000 });
  await admin.getByText("Restaurant approved.", { exact: true }).waitFor();
  await admin.getByLabel("Account and session").click();
  await admin.getByRole("button", {name:"Sign out",exact:true}).click();
  await admin.waitForURL("**/app/login");
  await login(admin, "admin", false);
  await noOverflow(admin, 390);
  // A reload restores the real refresh session, and a foreign role URL is
  // redirected to the server-verified role.
  await admin.goto(base.href + "app/customer");
  await admin.waitForURL("**/app/admin");
  await admin.getByRole("heading", { name: "Operations centre" }).waitFor();
  assert.equal(await admin.getByRole("button", { name: "Open Tomato assistant" }).count(), 0);
  assert.equal(
    await admin.evaluate(() => localStorage.length + sessionStorage.length),
    0,
  );
  await login(restaurant, "restaurant", false);
  await restaurant.getByRole("link",{name:"Pickup location",exact:true}).click();
  await restaurant.getByLabel("Latitude", { exact: true }).fill("40.72");
  await restaurant.getByLabel("Longitude", { exact: true }).fill("-74.01");
  await restaurant.getByRole("button", { name: "Save pickup point" }).click();
  await restaurant
    .getByText("Saved.", { exact: true })
    .waitFor({ timeout: 20000 });
  await restaurant.getByRole("link",{name:"Menu",exact:true}).click();
  await restaurant
    .getByLabel("Item name")
    .fill("Demo bowl " + suffix.slice(0, 5));
  await restaurant.getByLabel("Price (₹)").fill("5");
  await restaurant.getByRole("button", { name: "Add menu item" }).click();
  await restaurant
    .getByText("Menu item added.", { exact: true })
    .waitFor({ timeout: 20000 });
  const photoItem = restaurant.locator(".availability-row").filter({ hasText: "Demo bowl " + suffix.slice(0, 5) });
  // Edit the actual base price, verify it is shown, then restore the existing
  // smoke fixture's ₹5 price before testing the 20% discount and checkout.
  await noOverflow(restaurant, 390);
  await photoItem.getByRole("button", { name: /Edit price:/ }).click();
  await photoItem.getByLabel("New base price (₹)").fill("6.50");
  await photoItem.getByRole("button", { name: "Save price" }).click();
  await photoItem.getByText("₹6.50", { exact: true }).waitFor({ timeout: 20000 });
  await photoItem.getByText("Price updated.", { exact: true }).waitFor();
  await photoItem.getByRole("button", { name: /Edit price:/ }).click();
  await photoItem.getByLabel("New base price (₹)").fill("5.00");
  await noOverflow(restaurant, 390);
  await photoItem.getByRole("button", { name: "Save price" }).click();
  await photoItem.getByText("₹5.00", { exact: true }).waitFor({ timeout: 20000 });

  const image = await (await import("sharp")).default({create:{width:40,height:40,channels:3,background:"#b93f2b"}}).png().toBuffer();
  await photoItem.locator("input[type=file]").setInputFiles({name:"test.png",mimeType:"image/png",buffer:image});
  await photoItem.locator("img").waitFor({timeout:20000});
  await restaurant.getByRole("link",{name:"Promotions",exact:true}).click();
  await restaurant.getByLabel("Menu item", { exact: true }).selectOption({ label: "Demo bowl " + suffix.slice(0, 5) });
  await restaurant.getByLabel("Discount (%)").fill("20");
  await restaurant.getByRole("button", { name: "Publish discount" }).click();
  await restaurant.getByText("Discount published.", { exact: true }).waitFor({ timeout: 20000 });
  await noOverflow(restaurant, 390);
  const rider = await createPage({
    geolocation: { latitude: 40.72, longitude: -74.01 },
    permissions: ["geolocation"],
  });
  await rider.goto(base.href + "app/login");
  await rider.getByRole("button", { name: "Create an account" }).click();
  await rider.getByRole("radio", { name: /Deliver food/ }).check();
  await rider.getByLabel("Name", { exact: true }).fill("Test Rider");
  await rider.getByLabel("Email", { exact: true }).fill(emails.rider);
  await rider.getByLabel("Password", { exact: true }).fill(password);
  await rider.getByLabel("I confirm I am 18 years of age or older.").check();
  await rider.getByRole("button", { name: "Create rider account" }).click();
  await rider.waitForURL("**/app/rider");
  await rider.getByLabel("Orders you can carry").selectOption("5");
  await rider.getByRole("button", { name: "Save capacity" }).click();
  await rider.getByRole("button", { name: "Save capacity" }).waitFor();
  await rider.waitForFunction(() => [...document.querySelectorAll(".metric")].some(el => el.textContent.includes("Current limit") && el.textContent.includes("5")));
  await rider.getByRole("button", { name: "Go online" }).click();
  await rider
    .locator(".metric")
    .filter({ hasText: "Backend availability" })
    .getByText("Online", { exact: true })
    .waitFor({ timeout: 20000 });
  await noOverflow(rider, 390);
  assert.equal(await rider.getByRole("button", { name: "Open Tomato assistant" }).count(), 0);
  const customer = await createPage({ viewport: { width: 390, height: 844 } });
  await customer.goto(base.href + "app/login");
  await customer
    .getByRole("button", { name: "Create an account" })
    .click();
  await customer.getByLabel("Name", { exact: true }).fill("Test customer");
  await customer.getByLabel("Email", { exact: true }).fill(emails.customer);
  await customer.getByLabel("Password", { exact: true }).fill(password);
  await customer.getByLabel("I confirm I am 18 years of age or older.").check();
  await customer
    .getByRole("button", { name: "Create customer account" })
    .click();
  await customer.waitForURL("**/app/customer");
  const openAssistant = customer.getByRole("button", { name: "Open Tomato assistant" });
  const customerAssistant = customer.getByRole("dialog", { name: "Ask Tomato" });
  let assistantRequests = 0;
  customer.on("request", req => {
    if (req.method() === "POST" && new URL(req.url()).pathname === "/api/portal/customer/assistant") assistantRequests++;
  });
  await openAssistant.waitFor();
  assert.ok(!(await customerAssistant.isVisible()), "assistant must be minimized initially");
  await openAssistant.click();
  await customerAssistant.waitFor();
  assert.equal(assistantRequests, 0, "opening the panel must not invoke AI");
  await customer.getByLabel("Your question").fill("What are today's best deals?");
  await customer.getByText("Optional meal filters",{exact:true}).click();
  await customer.getByLabel("Dish name").fill("Demo bowl " + suffix.slice(0,5));
  await customer.getByRole("button",{name:"Ask Tomato",exact:true}).click();
  await customer.locator(".assistant-item").filter({hasText:"Demo bowl "+suffix.slice(0,5)}).waitFor();
  assert.ok((await customer.locator(".assistant-reply").innerText()).includes("₹4.00"));
  await noOverflow(customer,320);
  assert.equal(assistantRequests, 1, "one question invokes exactly one request");
  await customer.keyboard.press("Escape");
  await customerAssistant.waitFor({ state:"hidden" });
  await customer.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open Tomato assistant");
  await openAssistant.click();
  assert.ok((await customer.locator(".assistant-reply").innerText()).includes("₹4.00"), "minimized result is retained");
  assert.equal(assistantRequests, 1);
  await noOverflow(customer,390);
  await customer.getByRole("link",{name:"Deals",exact:true}).click();
  await customerAssistant.waitFor({ state:"hidden" });
  await openAssistant.waitFor();
  await customer.locator(".deal-card").filter({ hasText: "Demo bowl " + suffix.slice(0, 5) })
    .getByText("20% off", { exact: true }).waitFor({ timeout: 20000 });
  await customer.getByRole("button", { name: /View Demo bowl.* deal/ }).click();
  await customer.getByRole("button", { name: /Add Demo bowl/ }).click();
  const cartRibbon = customer.locator(".cart-ribbon");
  await cartRibbon.waitFor();
  await cartRibbon.scrollIntoViewIfNeeded();
  const cartBox = await cartRibbon.boundingBox(), chatBox = await openAssistant.boundingBox();
  assert.ok(cartBox && chatBox && (cartBox.y >= chatBox.y + chatBox.height || chatBox.y >= cartBox.y + cartBox.height ||
    cartBox.x >= chatBox.x + chatBox.width || chatBox.x >= cartBox.x + cartBox.width), "launcher does not cover cart ribbon");
  // Simulate a kitchen selling out while this customer has a populated cart.
  await restaurant.getByRole("link",{name:"Menu",exact:true}).click();
  await customer.getByRole("link",{name:"Cart",exact:true}).click();
  await restaurant.getByRole("button", { name: /Mark unavailable: Demo bowl/ }).click();
  await restaurant.getByRole("button", { name: /Mark available: Demo bowl/ }).waitFor();
  await customer.getByRole("button", { name: "Remove unavailable items" }).waitFor({ timeout: 30000 });
  assert.ok(await customer.getByRole("button", { name: "Place order" }).isDisabled());
  await customer.getByRole("button", { name: "Remove unavailable items" }).click();
  await restaurant.getByRole("button", { name: /Mark available: Demo bowl/ }).click();
  await restaurant.getByRole("button", { name: /Mark unavailable: Demo bowl/ }).waitFor();
  await customer.getByRole("link",{name:/Continue shopping/}).click();
  await customer.getByRole("button", { name: /Add Demo bowl/ }).click({ timeout: 30000 });
  await customer.getByRole("link",{name:"Cart",exact:true}).click();
  await customer.getByLabel("Delivery latitude").fill("40.721");
  await customer.getByLabel("Delivery longitude").fill("-74.011");
  await customer.getByRole("button", { name: "Place order" }).click();
  await customer
    .getByText("Payment confirmation is required.", { exact: false })
    .waitFor({ timeout: 20000 });
  await customer.getByText(/placed at ₹4\.00/).waitFor();
  await customer.getByRole("button", { name: "Mock pay" }).click();
  await restaurant.getByRole("link",{name:"Kitchen orders",exact:true}).click();
  await restaurant
    .getByRole("button", { name: "Accept", exact: true })
    .click({ timeout: 20000 });
  // Refresh the simulated fix before dispatch as well as at handoff.
  // Mobile browsers can age a stationary virtual location while shopping.
  const pickupPing = rider.waitForResponse(response => {
    if (!response.url().endsWith("/location") || response.request().method() !== "POST" || response.status() !== 204) return false;
    return response.request().postDataJSON().fix_age_ms < 20000;
  }, { timeout: 20000 });
  await rider.context().setGeolocation({ latitude: 40.72, longitude: -74.01, accuracy: 10 });
  await pickupPing;
  await restaurant
    .getByRole("button", { name: "Mark ready" })
    .click({ timeout: 20000 });
  await rider.getByRole("link",{name:"Incoming offers",exact:true}).click();
  await rider
    .getByRole("button", { name: "Accept", exact: true })
    .click({ timeout: 30000 });
  await rider.getByRole("link",{name:"Deliveries",exact:true}).click();
  await rider.getByRole("button",{name:"Stop sharing",exact:true}).waitFor();
  await rider
    .getByRole("button", { name: "Confirm pickup" })
    .click({ timeout: 20000 });
  // Actual portal positions never request third-party tiles before consent.
  let portalTileRequests = 0;
  await customer.route("https://tile.openstreetmap.org/**", async route => {
    portalTileRequests++;
    await route.abort();
  });
  const sprite = customer.waitForResponse(response =>
    /\/app\/assets\/rider-marker-[^/]+\.webp$/.test(response.url()) &&
    response.status() === 200 && response.headers()["content-type"]?.includes("image/webp"), { timeout: 20000 });
  await customer.getByRole("button", { name: "Open", exact: true }).click();
  await customer.getByRole("heading", { name: /Track order/ }).waitFor();
  await sprite;
  await customer.getByRole("img", { name: /Rider position from the latest confirmed GPS update/ }).waitFor({ timeout: 20000 });
  assert.ok(await customer.getByRole("button", { name: "Show street map" }).isVisible());
  assert.equal(portalTileRequests, 0, "Actual tracking must not request third-party tiles before explicit activation");
  // Playwright's stationary mock fix can age during the sold-out/restore steps.
  // Actually simulate arrival, and require a fresh accepted GPS ping before
  // requesting the proximity-checked handoff. Never bypass server validation.
  await rider.bringToFront();
  const arrival = rider.waitForResponse(response => {
    if (!response.url().endsWith("/location") || response.request().method() !== "POST" || response.status() !== 204) return false;
    const position = response.request().postDataJSON();
    return position.latitude === 40.721 && position.longitude === -74.011 && position.fix_age_ms < 20000;
  }, { timeout: 20000 });
  await rider.context().setGeolocation({ latitude: 40.721, longitude: -74.011, accuracy: 10 });
  await arrival;
  await rider
    .getByRole("button", { name: "Request delivery confirmation" })
    .click({ timeout: 20000 });
  await rider.getByText("Awaiting customer confirmation", { exact: true }).waitFor();
  await customer.getByRole("button", { name: "Confirm receipt", exact: true }).click({ timeout: 20000 });
  await customer
    .locator(".order-row")
    .getByText("Delivered", { exact: true })
    .waitFor({ timeout: 20000 });
  await customer.getByRole("button", { name: "Where is my order?" }).click();
  await customer
    .getByText(/Delivery is confirmed/i)
    .waitFor({ timeout: 20000 });
  await restaurant.getByRole("link",{name:"Sales analytics",exact:true}).click();
  await restaurant.locator("#analytics .metric").filter({ hasText: "Completed sales" })
    .getByText("₹4.00", { exact: true }).waitFor({ timeout: 35000 });
  await restaurant.getByRole("button", { name: "Open Tomato assistant" }).click();
  await restaurant.getByRole("dialog", { name:"Kitchen insights" }).waitFor();
  await restaurant.getByLabel("Your question").fill("Show my sales this week");
  await restaurant.getByRole("button",{name:"Ask Tomato",exact:true}).click();
  await restaurant.locator(".assistant-reply").getByText(/gross sales/).waitFor();
  assert.ok((await restaurant.locator(".assistant-reply").innerText()).includes("₹4.00"));
  await noOverflow(restaurant,320);
  await restaurant.getByRole("button", { name: "Close Tomato assistant" }).click();
  await restaurant.getByRole("dialog", {name:"Kitchen insights"}).waitFor({state:"hidden"});
  await noOverflow(customer, 390);
  await rider.getByRole("button", { name: "Stop sharing" }).click();
  await customer.getByRole("link",{name:"Receipt",exact:true}).click();
  await customer.getByRole("heading",{name:"Payment receipt"}).waitFor();
  assert.ok(await customer.locator(".paid-total").getByText("₹4.00").isVisible());
  await noOverflow(customer,320);
  await customer.reload();
  await customer.getByRole("heading",{name:"Payment receipt"}).waitFor();
  await customer.getByLabel("Account and session").click();
  await customer.getByRole("button", { name: "Sign out", exact: true }).click();
  await customer.waitForURL("**/app/login");
  assert.ok(!(await customer.context().cookies()).some(cookie => cookie.name === "__Host-tomato_session"));
  await customer.goto(base.href + "app/customer");
  await customer.waitForURL("**/app/login");
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      result: "passed",
      roles: 4,
      orders_delivered: 1,
      mobile_width: 390,
      browser_errors: errors.length,
    }),
  );
} finally {
  await browser.close();
}
