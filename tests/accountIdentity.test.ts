import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

process.env.NODE_ENV = "test";
process.env.ENABLE_EVAL_HOOKS = "true";
process.env.DEPLOYMENT_PROFILE = "evaluation";
process.env.JWT_SECRET = "account-test-fixture-secret-not-for-deployment";
process.env.WEBHOOK_SECRET = "whsec_aiopen_r2_test";
process.env.APP_PUBLIC_ORIGIN = "http://localhost:3000";
process.env.ENABLE_CUSTOMER_SIGNUP = "true";

const { buildApp } = await import("../src/app.js");
const { pool } = await import("../src/config/database.js");
const { provisionAccount } = await import(
  "../src/modules/accounts/accountService.js"
);
const { createSession } = await import("../src/modules/accounts/sessionService.js");
const { issueEnrollment } = await import("../src/modules/accounts/passkeyService.js");
const { hashPassword, verifyPassword } = await import(
  "../src/modules/accounts/password.js"
);
const { removeRiderLocations } = await import("../src/modules/riders/riderLocationService.js");
const { dispatchReadyOrder } = await import("../src/modules/dispatch/dispatchOfferService.js");
const password = "disposable-test-" + randomUUID();
const suffix = randomUUID();
const actors: string[] = [];
let app: Awaited<ReturnType<typeof buildApp>>;
const origin = "http://localhost:3000";

before(async () => {
  app = await buildApp({ logger: false });
});
after(async () => {
  if (app) {
    await removeRiderLocations(actors);
    await app.close();
  }
  await pool.query(
    "DELETE FROM payment_events WHERE order_id IN (SELECT id FROM orders WHERE customer_id=ANY($1::uuid[]))",
    [actors],
  );
  await pool.query("DELETE FROM orders WHERE customer_id=ANY($1::uuid[])", [
    actors,
  ]);
  await pool.query(
    "DELETE FROM menu_items WHERE restaurant_id=ANY($1::uuid[])",
    [actors],
  );
  await pool.query("DELETE FROM actors WHERE id=ANY($1::uuid[])", [actors]);
  await pool.end();
});

test("passwords are salted and asynchronous verification rejects wrong credentials", async () => {
  const a = await hashPassword(password),
    b = await hashPassword(password);
  assert.notEqual(a, b);
  assert.ok(!a.includes(password));
  assert.ok(await verifyPassword(password, a));
  assert.equal(await verifyPassword("wrong", a), false);
  assert.equal(await verifyPassword(password, "bad-hash"), false);
});

test("real accounts, strict roles, rotating cookie, scoped orders and mock payment", async () => {
  const admin = await provisionAccount({
    email: `admin-${suffix}@example.test`,
    password,
    display_name: "Admin fixture",
    role: "admin",
  });
  actors.push(admin.id);
  const send = (
    url: string,
    payload: object = {},
    token?: string,
    headers: Record<string, string> = {},
  ) =>
    app.inject({
      method: "POST",
      url,
      payload,
      headers: {
        origin,
        ...(token ? { authorization: "Bearer " + token } : {}),
        ...headers,
      },
    });
  const login = (email: string, pass = password) =>
    send("/api/auth/login", { email, password: pass });
  const badOrigin = await send(
    "/api/auth/login",
    { email: admin.email, password },
    undefined,
    { origin: "https://other.example" },
  );
  assert.equal(badOrigin.statusCode, 403);
  assert.equal((await login(admin.email, "wrong")).statusCode, 401);
  assert.equal(
    (await login("missing-" + suffix + "@example.test")).statusCode,
    401,
  );
  const logged = await login(admin.email);
  assert.equal(logged.statusCode, 200, logged.body);
  assert.equal(logged.json().mode, "enroll");
  assert.equal(logged.json().access_token, undefined);
  assert.equal(logged.headers["set-cookie"], undefined);
  assert.equal(logged.headers["cache-control"], "no-store");
  const code = await issueEnrollment(admin.email, false);
  const enroll = await send("/api/auth/mfa/enroll", { ticket: logged.json().ticket, code: code.enrollment_code });
  assert.equal(enroll.statusCode, 401, "operator reissue invalidates old login tickets");
  const fresh = await login(admin.email);
  const options = await send("/api/auth/mfa/enroll", { ticket: fresh.json().ticket, code: code.enrollment_code });
  assert.equal(options.statusCode, 200, options.body);
  const invalid = await send("/api/auth/mfa/verify", { ticket: options.json().ticket, response: { id: "fake" } });
  assert.equal(invalid.statusCode, 401);
  assert.equal((await send("/api/auth/mfa/verify", { ticket: options.json().ticket, response: { id: "fake" } })).statusCode, 401);
  // Fixture session for authorization tests only. Actual WebAuthn registration
  // and assertion are exercised by the isolated HTTPS Playwright smoke.
  const adminSession = await createSession(admin);
  const adminToken = app.jwt.sign({ sub: admin.id, role: admin.role, sid: adminSession.sid }, { expiresIn: "5m" });

  const register = async (name: string) => {
    const result = await send("/api/auth/register", {
      display_name: name,
      email: name + "-" + suffix + "@example.test",
      password, age_confirmed: true,
    });
    assert.equal(result.statusCode, 201, result.body);
    actors.push(result.json().account.id);
    return result.json();
  };
  assert.equal(
    (
      await send("/api/auth/register", {
        display_name: "bad",
        email: "bad-" + suffix + "@example.test",
        password,
        role: "admin", age_confirmed: true,
      })
    ).statusCode,
    400,
  );
  assert.equal((await send("/api/auth/register", { display_name: "Underage", email: "underage-"+suffix+"@example.test", password, age_confirmed: false })).statusCode, 400);
  const customer = await register("customer"),
    other = await register("other");
  assert.ok((await pool.query("SELECT age_confirmed_at FROM account_credentials WHERE actor_id=$1", [customer.account.id])).rows[0].age_confirmed_at);
  const loggedCustomer = await login(customer.account.email);
  const initial = String(loggedCustomer.headers["set-cookie"]);
  assert.match(initial, /HttpOnly/i);
  assert.match(initial, /SameSite=Strict/i);
  assert.equal(loggedCustomer.json().expires_in, 300);
  const oldCookie = initial.split(";")[0];
  const refresh = await send("/api/auth/refresh", {}, undefined, { cookie: oldCookie });
  assert.equal(refresh.statusCode, 200, refresh.body);
  const renewed = String(refresh.headers["set-cookie"]).split(";")[0];
  assert.notEqual(renewed, oldCookie);
  assert.equal((await send("/api/auth/refresh", {}, undefined, { cookie: oldCookie })).statusCode, 401);
  const me = (token: string) => app.inject({ url: "/api/auth/me", headers: { authorization: "Bearer " + token } });
  assert.equal((await me(refresh.json().access_token)).statusCode, 401);
  assert.equal((await send("/api/auth/refresh", {}, undefined, { cookie: renewed })).statusCode, 401);
  assert.equal((await me(customer.access_token)).statusCode, 200, "unrelated family stays active");
  const logout = await login(customer.account.email);
  assert.equal((await send("/api/auth/logout", {}, undefined, { cookie: String(logout.headers["set-cookie"]).split(";")[0] })).statusCode, 204);
  assert.equal((await me(logout.json().access_token)).statusCode, 401);
  const race = await login(other.account.email);
  const raceCookie = String(race.headers["set-cookie"]).split(";")[0];
  const results = await Promise.all([0,1].map(() => send("/api/auth/refresh", {}, undefined, { cookie: raceCookie })));
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200,401]);
  assert.equal((await me(results.find(r => r.statusCode === 200)!.json().access_token)).statusCode, 401);
  const missingAge = await send("/api/auth/register", { display_name: "Missing age", email: "missing-age-"+suffix+"@example.test", password });
  assert.equal(missingAge.statusCode, 400);
  const limited = await send("/api/auth/register", { display_name: "Limited", email: "limited-"+suffix+"@example.test", password, age_confirmed: true }, undefined, { "x-forwarded-for": "198.51.100.5" });
  assert.equal(limited.statusCode, 429);
  // Use a second client IP so the original registration throttling test stays intact.
  const signup = async (role: "restaurant" | "rider") => app.inject({
    method: "POST", url: "/api/auth/register", remoteAddress: "192.0.2.31",
    headers: { origin }, payload: {
      role, email: "self-" + role + "-" + suffix + "@example.test", password,
      display_name: "Self registered " + role, age_confirmed: true,
    },
  });
  const pending = await signup("restaurant");
  assert.equal(pending.statusCode, 201, pending.body);
  assert.equal(pending.json().approval_pending, true);
  assert.equal(pending.json().access_token, undefined);
  assert.equal(pending.headers["set-cookie"], undefined);
  const get = (url: string, token: string) => app.inject({ url, headers: { authorization: "Bearer " + token } });
  const pendingList = await get("/api/accounts/pending", adminToken);
  assert.equal(pendingList.statusCode, 200, pendingList.body);
  const applicant = pendingList.json().accounts.find((a: {email: string}) => a.email === "self-restaurant-" + suffix + "@example.test");
  assert.ok(applicant);
  actors.push(applicant.id);
  const pendingLogin = await login(applicant.email);
  assert.equal(pendingLogin.statusCode, 403);
  assert.equal(pendingLogin.headers["set-cookie"], undefined);
  const discover = async () => (await get("/api/portal/restaurants?limit=100", customer.access_token)).json().restaurants;
  assert.ok(!(await discover()).some((r: {id: string}) => r.id === applicant.id));
  assert.equal((await get("/api/accounts/pending", customer.access_token)).statusCode, 403);
  const approval = "/api/accounts/" + applicant.id + "/approve";
  assert.equal((await send(approval, {}, customer.access_token)).statusCode, 403);
  assert.equal((await send(approval, {}, adminToken, {origin: "https://wrong.example"})).statusCode, 403);
  const approvals = await Promise.all([send(approval, {}, adminToken), send(approval, {}, adminToken)]);
  assert.deepEqual(approvals.map(r => r.statusCode).sort(), [200, 409]);
  const approved = await login(applicant.email);
  assert.equal(approved.statusCode, 200, approved.body);
  assert.ok(approved.json().access_token);
  assert.equal(approved.json().mfa_required, undefined);
  assert.ok((await discover()).some((r: {id: string; latitude: number | null}) => r.id === applicant.id && r.latitude === null));
  assert.equal((await pool.query("SELECT approved_by FROM account_credentials WHERE actor_id=$1", [applicant.id])).rows[0].approved_by, admin.id);
  const signupRider = await signup("rider");
  assert.equal(signupRider.statusCode, 201, signupRider.body);
  const selfRider = signupRider.json().account;
  actors.push(selfRider.id);
  assert.equal(selfRider.role, "rider");
  assert.ok(signupRider.json().access_token);
  assert.equal((await pool.query("SELECT capacity FROM riders WHERE actor_id=$1", [selfRider.id])).rows[0].capacity, 2);
  assert.equal((await login(selfRider.email)).json().mfa_required, undefined);
  const partner = {
    display_name: "Kitchen",
    email: "kitchen-" + suffix + "@example.test",
    password,
    role: "restaurant",
  };
  assert.equal(
    (await send("/api/accounts", partner, customer.access_token)).statusCode,
    403,
  );
  assert.equal(
    (await send("/api/accounts", { ...partner, role: "admin" }, adminToken))
      .statusCode,
    400,
  );
  const created = await send("/api/accounts", partner, adminToken);
  assert.equal(created.statusCode, 201, created.body);
  const restaurant = created.json();
  actors.push(restaurant.id);
  const riderResponse = await send(
    "/api/accounts",
    {
      display_name: "Rider",
      email: "rider-" + suffix + "@example.test",
      password,
      role: "rider",
      capacity: 2,
    },
    adminToken,
  );
  assert.equal(riderResponse.statusCode, 201, riderResponse.body);
  const rider = riderResponse.json();
  actors.push(rider.id);
  assert.equal(
    (
      await pool.query("SELECT capacity FROM riders WHERE actor_id=$1", [
        rider.id,
      ])
    ).rows[0].capacity,
    2,
  );
  const partnerLogin = await login(restaurant.email);
  assert.equal(partnerLogin.statusCode, 200);
  assert.equal(partnerLogin.json().mfa_required, undefined);
  const restaurantToken = partnerLogin.json().access_token;
  assert.equal(
    (
      await app.inject({
        method: "PUT",
        url: `/api/restaurants/${restaurant.id}/location`,
        headers: { authorization: "Bearer " + restaurantToken },
        payload: { latitude: 12.9, longitude: 77.6 },
      })
    ).statusCode,
    204,
  );
  const item = await send(
    "/api/portal/menu",
    { name: "Test meal", price_cents: 899 },
    restaurantToken,
  );
  assert.equal(item.statusCode, 201, item.body);
  const order = await send(
    "/api/orders",
    {
      restaurant_id: restaurant.id,
      delivery_location: { latitude: 12.91, longitude: 77.61 },
      items: [{ menu_item_id: item.json().id, quantity: 1 }],
    },
    customer.access_token,
    { "idempotency-key": randomUUID() },
  );
  assert.equal(order.statusCode, 201, order.body);
  const orderId = order.json().id;
  const list = (token: string) =>
    app.inject({
      url: "/api/portal/orders?limit=100",
      headers: { authorization: "Bearer " + token },
    });
  assert.ok(
    (await list(customer.access_token))
      .json()
      .orders.some((o: { id: string }) => o.id === orderId),
  );
  assert.ok(
    (await list(restaurantToken))
      .json()
      .orders.some((o: { id: string }) => o.id === orderId),
  );
  assert.ok(
    !(await list(other.access_token))
      .json()
      .orders.some((o: { id: string }) => o.id === orderId),
  );
  assert.equal(
    (
      await send(
        `/api/portal/orders/${orderId}/mock-payment`,
        {},
        other.access_token,
      )
    ).statusCode,
    404,
  );
  const paid = await send(
    `/api/portal/orders/${orderId}/mock-payment`,
    {},
    customer.access_token,
  );
  assert.equal(paid.statusCode, 200, paid.body);
  const replay = await send(
    `/api/portal/orders/${orderId}/mock-payment`,
    {},
    customer.access_token,
  );
  assert.equal(replay.statusCode, 200, replay.body);
  assert.equal(replay.json().duplicate, true);
  const record = await app.inject({
    url: `/api/orders/${orderId}`,
    headers: { authorization: "Bearer " + customer.access_token },
  });
  assert.equal(record.json().payment_status, "SUCCEEDED");
  // Actual app order and dispatch. An evaluation rider nearer the pickup
  // must not receive this order or be stranded by the app-only handoff.
  assert.equal((await pool.query("SELECT delivery_confirmation_required FROM orders WHERE id=$1", [orderId])).rows[0].delivery_confirmation_required, true);
  const riderToken = signupRider.json().access_token;
  const evalActors = await send("/api/eval/actors", {riders:1,restaurants:0,customers:0,near:{lat:12.9,lng:77.6},rider_capacity:2});
  assert.equal(evalActors.statusCode,200,evalActors.body);
  const evalRider = evalActors.json().riders[0];
  actors.push(evalRider.id);
  assert.equal((await send(`/api/riders/${evalRider.id}/location`,{latitude:12.9,longitude:77.6},evalRider.token)).statusCode,204);
  assert.equal((await send(`/api/riders/${selfRider.id}/location`,{latitude:12.9004,longitude:77.6},riderToken)).statusCode,204);
  for (const status of ["ACCEPTED","READY"]) {
    const updated = await send(`/api/orders/${orderId}/status`,{status},restaurantToken);
    assert.equal(updated.statusCode,200,updated.body);
  }
  const capacityPath = `/api/riders/${selfRider.id}/capacity`;
  const setCapacity = (capacity: number, token = riderToken, url = capacityPath) =>
    app.inject({ method: "PATCH", url, payload: { capacity }, headers: { authorization: "Bearer " + token, origin } });
  assert.equal((await get(capacityPath, riderToken)).json().capacity, 2);
  assert.equal((await setCapacity(0)).statusCode, 400);
  assert.equal((await setCapacity(11)).statusCode, 400);
  assert.equal((await setCapacity(5, customer.access_token)).statusCode, 403);
  assert.equal((await setCapacity(5, evalRider.token, `/api/riders/${evalRider.id}/capacity`)).statusCode, 401);
  assert.equal((await setCapacity(5, riderToken, `/api/riders/${evalRider.id}/capacity`)).statusCode, 403);
  assert.equal((await setCapacity(5)).json().capacity, 5);
  const [dispatch, capacityChange] = await Promise.all([dispatchReadyOrder(orderId), setCapacity(1)]);
  // SKIP LOCKED may yield once during a competing capacity edit; retry after
  // resetting the outbox's next-attempt timestamp exactly as a worker would.
  assert.equal(capacityChange.statusCode, 200, capacityChange.body);
  if (!dispatch) {
    await pool.query("UPDATE dispatch_outbox SET next_attempt_at=clock_timestamp() WHERE order_id=$1", [orderId]);
    assert.ok(await dispatchReadyOrder(orderId));
  }
  const reserved = (await get(capacityPath, riderToken)).json();
  assert.deepEqual(reserved, { capacity: 1, active: 0, reserved: 1, available: 0 });
  const offered = (await get(`/api/riders/${selfRider.id}/offers`,riderToken)).json().offers.find((o:{order_id:string})=>o.order_id===orderId);
  assert.ok(offered,"app rider gets the application order");
  assert.ok(!(await get(`/api/riders/${evalRider.id}/offers`,evalRider.token)).json().offers.some((o:{order_id:string})=>o.order_id===orderId));
  assert.equal((await send(`/api/riders/${selfRider.id}/offers/${offered.offer_id}/accept`,{},riderToken)).statusCode,200);
  assert.deepEqual((await get(capacityPath, riderToken)).json(), { capacity: 1, active: 1, reserved: 0, available: 0 });
  assert.equal((await send(`/api/orders/${orderId}/status`,{status:"PICKED_UP"},riderToken)).statusCode,200);
  await removeRiderLocations([selfRider.id]);
  const requestPath = `/api/orders/${orderId}/delivery-request`;
  const confirmPath = `/api/orders/${orderId}/delivery-confirmation`;
  const ping = (latitude: number, accuracy_m: number, fix_age_ms = 0) => send(
    `/api/riders/${selfRider.id}/location`,
    { latitude, longitude: 77.61, accuracy_m, fix_age_ms }, riderToken,
  );
  const errorCode = (r: {json: () => {error: {code: string}}}) => r.json().error.code;
  assert.equal(errorCode(await send(`/api/orders/${orderId}/status`, {status:"DELIVERED"}, riderToken)), "CUSTOMER_CONFIRMATION_REQUIRED");
  assert.equal(errorCode(await send(`/api/orders/${orderId}/status`, {status:"DELIVERED"}, adminToken)), "CUSTOMER_CONFIRMATION_REQUIRED");
  assert.equal((await send(requestPath, {}, customer.access_token)).statusCode, 403);
  assert.equal((await send(confirmPath, {request_id: randomUUID()}, riderToken)).statusCode, 403);
  assert.equal(errorCode(await send(requestPath, {}, riderToken)), "DELIVERY_GPS_UNAVAILABLE");
  assert.equal((await ping(12.91, 150)).statusCode, 204);
  assert.equal(errorCode(await send(requestPath, {}, riderToken)), "DELIVERY_GPS_INACCURATE");
  assert.equal((await ping(12.915, 5)).statusCode, 204);
  assert.equal(errorCode(await send(requestPath, {}, riderToken)), "DELIVERY_TOO_FAR");
  assert.equal((await ping(12.91, 5, 25000)).statusCode, 204);
  assert.equal(errorCode(await send(requestPath, {}, riderToken)), "DELIVERY_GPS_UNAVAILABLE");
  assert.equal((await ping(12.91, 5)).statusCode, 204);
  const requests = await Promise.all([send(requestPath, {}, riderToken),send(requestPath, {}, riderToken)]);
  assert.ok(requests.every(r => r.statusCode === 200), requests.map(r=>r.body).join("\n"));
  const oldRequest = requests[0].json().request_id;
  assert.equal(requests[1].json().request_id,oldRequest);
  assert.equal((await get(`/api/orders/${orderId}/tracking`,customer.access_token)).json().delivery_request.request_id,oldRequest);
  assert.equal((await get(`/api/orders/${orderId}/tracking`,other.access_token)).statusCode,403);
  assert.equal((await send(confirmPath,{request_id:oldRequest},other.access_token)).statusCode,403);
  await pool.query("UPDATE delivery_handoffs SET requested_at=now()-interval '4 minutes', expires_at=now()-interval '1 minute' WHERE order_id=$1",[orderId]);
  assert.equal(errorCode(await send(confirmPath,{request_id:oldRequest},customer.access_token)),"HANDOFF_EXPIRED");
  assert.equal((await ping(12.91,5)).statusCode,204);
  const renewedHandoff = await send(requestPath,{},riderToken);
  assert.equal(renewedHandoff.statusCode,200,renewedHandoff.body);
  const requestId = renewedHandoff.json().request_id;
  assert.notEqual(requestId,oldRequest);
  assert.equal(errorCode(await send(confirmPath,{request_id:oldRequest},customer.access_token)),"HANDOFF_EXPIRED");
  assert.equal((await ping(12.915,5)).statusCode,204);
  assert.equal(errorCode(await send(confirmPath,{request_id:requestId},customer.access_token)),"DELIVERY_TOO_FAR");
  assert.equal((await get(`/api/orders/${orderId}`,customer.access_token)).json().status,"PICKED_UP");
  assert.equal((await ping(12.91,5)).statusCode,204);
  const confirmed = await Promise.all([send(confirmPath,{request_id:requestId},customer.access_token),
    send(confirmPath,{request_id:requestId},customer.access_token)]);
  assert.ok(confirmed.every(r=>r.statusCode===200),confirmed.map(r=>r.body).join("\n"));
  assert.equal((await get(`/api/orders/${orderId}`,customer.access_token)).json().status,"DELIVERED");
  const handoff = (await pool.query("SELECT confirmed_at FROM delivery_handoffs WHERE order_id=$1",[orderId])).rows[0];
  assert.ok(handoff.confirmed_at);
  assert.equal((await list(customer.access_token)).json().orders.find((o:{id:string})=>o.id===orderId).delivery_request,null);

  const fake = app.jwt.sign(
    { sub: randomUUID(), role: "admin" },
    { expiresIn: "1h" },
  );
  assert.equal(
    (
      await send(
        "/api/accounts",
        { ...partner, email: "fake-" + suffix + "@example.test" },
        fake,
      )
    ).statusCode,
    401,
  );
  const device = await login(customer.account.email);
  assert.equal((await send("/api/auth/logout-all", {}, device.json().access_token)).statusCode, 204);
  assert.equal((await me(customer.access_token)).statusCode, 401);
  assert.equal((await me(device.json().access_token)).statusCode, 401);
  assert.equal((await me(other.access_token)).statusCode, 200);
});

test("demo requires a current approved administrator browser session", async () => {
  const { sessionCookie } = await import("../src/modules/accounts/sessionCookie.js");
  const { rotateSession, revokeSession } = await import("../src/modules/accounts/sessionService.js");
  const admin = await provisionAccount({ email: `demo-admin-${suffix}@example.test`, password, display_name: "Demo admin", role: "admin" });
  actors.push(admin.id);
  const customer = await provisionAccount({ email: `demo-customer-${suffix}@example.test`, password, display_name: "Demo customer", role: "customer" }, { ageConfirmed: true });
  actors.push(customer.id);
  // Directly create sessions here; browser CI exercises actual passkey enrollment.
  const first = await createSession(admin);
  const other = await createSession(customer);
  const cookie = (token: string) => sessionCookie(token, 60).split(";")[0]!;
  const get = (url: string, token: string) => app.inject({ method: "GET", url, headers: { cookie: cookie(token) } });
  const demo = await get("/live-demo", first.token);
  assert.equal(demo.statusCode, 200);
  assert.match(demo.body, /Dispatch control room/);
  assert.match(String(demo.headers["content-security-policy"]), /script-src 'self'/);
  assert.equal(demo.headers["cache-control"], "no-store");
  assert.equal((await get("/demo/app.js", first.token)).statusCode, 200);
  assert.equal((await get("/live-demo", other.token)).statusCode, 403);
  assert.equal((await get("/demo/app.js", other.token)).statusCode, 403);
  const next = await rotateSession(first.token);
  assert.equal((await get("/live-demo", first.token)).statusCode, 302);
  assert.equal((await get("/demo/app.js", first.token)).statusCode, 401);
  assert.equal((await get("/live-demo", next.token)).statusCode, 200);
  await revokeSession(next.token);
  assert.equal((await get("/live-demo", next.token)).headers.location, "/app/login");
  assert.equal((await get("/demo/style.css", next.token)).statusCode, 401);
});
