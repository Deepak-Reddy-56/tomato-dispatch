# Tomato Live — order dispatch and tracking backend

[![Backend CI](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/workflows/backend.yml/badge.svg)](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/workflows/backend.yml)
[![Azure Compose smoke](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/workflows/deployment.yml/badge.svg)](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/workflows/deployment.yml)

An API-first backend for the Tomato Live engineering challenge: dispatch ready orders asynchronously, prevent duplicate assignment and rider overloading, and stream order progress with an updated ETA.

**Stack:** Node.js 24 · TypeScript · Fastify · PostgreSQL 16 · Redis 7 · Docker Compose · Caddy HTTPS

| Evaluation resource | Link |
| --- | --- |
| Live API and interactive demo | [Azure HTTPS deployment](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/) |
| Role-based application | [Tomato Live app](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/app/) · [Account setup and application guide](docs/application.md) |
| OpenAPI | [Swagger UI](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/docs) |
| Health / dependency readiness | [Health](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/health) · [Readiness](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/ready) |
| Evidence and operations | [Benchmarks](docs/benchmark.md) · [Recovery tests](docs/recovery.md) · [Azure deployment](docs/azure-deployment.md) · [Security review](docs/security.md) · [Readiness checklist](docs/readiness.md) |

The live instance is a disposable **evaluation** environment, not a real payment or customer system. The React app at `/app/` uses separate credential-backed accounts; do not use real credentials or customer information on this public evaluation deployment.

## Results at a glance

The brief specifies 50,000 orders/day; assuming eight active hours, the average is **1.736 orders/s**.

| Observed synthetic workload | Completed | Elapsed | DB P95 READY → first offer | DB P95 READY → accept |
| --- | ---: | ---: | ---: | ---: |
| Local accelerated lifecycle, 100 orders/s | 50,000 / 50,000 | 500.80 s | 305.98 ms | 645.98 ms |
| Public Azure HTTPS, 100 riders, 3 orders/s | 300 / 300 | 109.25 s | 283 ms | 6,508 ms |
| Public Azure HTTPS, 100 riders, 3 orders/s | 2,700 / 2,700 | 903.14 s | 255 ms | 1,402 ms |

The 2,700-order run made 127,558 HTTP requests without observed failures. Its historical SQL audit found **zero duplicate assignments, rider mismatches or capacity violations**, with peak combined rider load of two. The local 50,000-order run also passed its historical audit. See the [measurement methodology, raw local reports and exact-run Azure audit](docs/benchmark.md).

These are accelerated synthetic deliveries, not real-world travel times, an eight-hour endurance test or a production SLA. The public deployment uses approximate ETA and the grounded local support fallback until authorized external routing/model services are configured.

## Requirements coverage

| Brief | Implementation |
| --- | --- |
| M1 — JWT, roles, validation | Role and ownership checks, Zod/Fastify validation, common error format |
| M2 — order state and idempotency | Transactional status transitions, customer-scoped idempotency, server-side pricing |
| M3 — location ingress | Redis GEO and 60-second online TTL; no PostgreSQL writes per ping |
| M4 — async dispatch | Durable PostgreSQL outbox, nearest candidates, 30-second offers, atomic capacity reservations |
| M5 — live tracking | Authenticated SSE, rider coordinates, refreshed route or approximate ETA |
| M6 — signed payment | Raw-body HMAC-SHA256, timestamp check, replay protection, amount verification |
| M7 — grounded support | Authorized read-only tools, deterministic answers, delay classification; optional external model mode; operator smoke verified model mode on Azure |
| G1 / G2 | Concurrency integration tests and default 200-order / 100-moving-rider simulator |
| Bonus | Multi-order route-aware batching, surge-aware dispatch and Redis-backed rate limits |

## Run locally

**Prerequisites:** Node.js 24, npm, Git, Docker Engine/Desktop with Compose. Run commands from the repository root on your development machine.

```bash
git clone https://github.com/Deepak-Reddy-56/tomato-dispatch.git
cd tomato-dispatch
cp .env.example .env
docker compose up -d postgres redis
npm ci
npm run migrate
npm run build
npm run dev
```

In Windows PowerShell, use `Copy-Item .env.example .env` instead of `cp` if needed; the other commands are the same. Copy the example only on first setup, not over a configured environment. For an interactive local demo set `ENABLE_EVAL_HOOKS=true` in your **local** `.env` before starting. Do not reuse local test credentials on a deployed service.

Open [http://localhost:3000/docs](http://localhost:3000/docs) (OpenAPI), `/health` (liveness), or `/ready` (PostgreSQL/Redis readiness). The optional evaluation dashboard is at `/`.

For development checks, use disposable local databases:

```sh
npm run typecheck
npm run build
npm run audit:deps
npm test
```

Tests use fixtures; never point them at the live instance. To run the default simulator, enable local evaluation hooks first.


Migrations are transactional, ordered, recorded by filename, and serialized with a PostgreSQL advisory lock. For an existing database where all migrations through 013 were applied manually, back it up and verify its schema first. Then run `npm run migrate -- --baseline-through=013_dispatch_outbox_database_polling.sql` once. This records your confirmed migration history (it does not validate old schema contents) and applies 014 onward. Never baseline a fresh or partially migrated database.

## Architecture

[Architecture and data model](ARCHITECTURE.md) · [Application design system](DESIGN.md)

The HTTP process and background worker are separate modules in one deployable. PostgreSQL is the durable queue and correctness boundary; Redis is the location, cache, rate-limit and invalidation layer.

```mermaid
flowchart LR
  C[Customers / restaurants / riders] --> A[Fastify API]
  P[Payment provider] --> A
  A --> D[(PostgreSQL)]
  D --> W[Async dispatch worker]
  A --> R[(Redis GEO + TTL)]
  W --> R
  W --> D
  D --> S[Tracking snapshot service]
  R --> H[Shared Redis Pub/Sub hub]
  H --> S
  S --> E[Authenticated SSE / support]
```

- **PostgreSQL is authoritative** for orders, payments, capacity reservations and offer history. A READY transition and durable dispatch-outbox insertion commit together. No dispatch work occurs inside the status HTTP request.
- The worker polls every 250 ms by default with bounded parallelism (configurable with `DISPATCH_POLL_MS`). Multiple workers can discover the same job safely: order locks use `FOR UPDATE SKIP LOCKED`, and all order mutations take the order lock first.
- A pending offer reserves one unit of rider capacity. Application riders select a persistent carrying limit from 1–10 in the shift dashboard (default 2); they may change it at any time, including each new shift. The same rider-row lock rejects reductions below active + reserved commitments with HTTP 409. Evaluator capacities remain 1–100. A rider-row lock serializes reservations and acceptance across *different* orders. Capacity is active assignments (READY or PICKED_UP) plus unexpired pending offers. Partial unique indexes enforce one pending and one accepted offer per order. Delivered/cancelled orders release capacity.
- Nearest-first Redis GEO discovery starts at 2 km and expands to 20 km. Contended rider rows may be skipped in favor of another eligible rider. Each offer expires after 30 seconds; database wall time is rechecked after lock acquisition. Late accepts return 409, not a duplicate assignment. Declines/expiry trigger reoffer; a 60-second cooldown avoids repeatedly targeting the same rider.
- Rider pings write only Redis: GEO, a 60-second online key, last-seen sorted set and location invalidation are updated atomically. An atomic sweep removes stale GEO members. No relational query is made per ping. Tracking refreshes from authoritative state on invalidation and every 15 seconds, so Pub/Sub loss is recoverable. One subscriber per API process, not per connection. Slow consumers are disconnected.
- For optional route-aware batching, the worker enumerates pickup-before-dropoff sequences for up to two commitments, and uses a deterministic nearest-eligible-stop heuristic (quadratic, not factorial) above two. An additional offer requires at least 100 m estimated savings over separate trips and bounded detour for every committed order; the check uses the same rider lock and includes pending reservations. This can reject a feasible but non-greedy route. It is a geographic heuristic, not global road-network optimization.
- Optional surge-aware dispatch samples up to 100 due jobs across 16 coarse geographic zones and counts online available slots among up to 100 nearby riders per zone. Pressure of 2 or 4 widens the initial search to 5 or 10 km, respectively. Jobs aged 30 s retain priority. Sampling failures fall back to normal dispatch. No surge pricing or demand forecasts are implied.
- Route ETA for a shared rider includes intervening route stops. Single-order route ETA uses a configured private OSRM-compatible router (cached); otherwise a distance-based estimate with a 1.3 detour factor and 25 km/h assumed speed is labeled `approximate`. No external routing provider is configured by default. ETA is unavailable when assignment/coordinates/freshness are missing. It is not a traffic forecast.

## API contract

HS256 JWT in `Authorization: Bearer TOKEN` for protected endpoints; production tokens must include a valid expiry. Roles: customer, restaurant, rider, admin. Actor tokens used for testing are issued by the evaluation hook. Application accounts use password sign-in, mandatory admin passkeys, age-attested opt-in registration for customers, riders and restaurants, manual restaurant approval, and revocable rotating refresh sessions described in [the application guide](docs/application.md); the evaluator token contract is unchanged. Errors use `{"error":{"code":"...","message":"...","details":[]}}` (details optional).

| Method and path | Role / purpose |
| --- | --- |
| POST /api/orders | Customer; required Idempotency-Key |
| GET /api/orders/:id | Order parties or admin |
| POST /api/orders/:id/status | Authorized state transition |
| GET /api/restaurants/:id/menu | Discover actual menu item IDs |
| PUT /api/restaurants/:id/location | Restaurant pickup coordinates |
| POST /api/riders/:id/location | Own rider position |
| GET /api/riders/:id/route | Own rider; current multi-order route estimate |
| GET /api/riders/:id/capacity | Own application rider; capacity, active, reserved, available slots |
| PATCH /api/riders/:id/capacity | Own application rider; `{"capacity":5}`; 1–10, rejects reduction below live load |
| GET /api/riders/:id/offers | Own pending offers |
| POST /api/riders/:id/offers/:offerId/accept | Own live offer |
| POST /api/riders/:id/offers/:offerId/decline | Own live offer |
| GET /api/orders/:id/track | Customer/admin SSE |
| GET /api/orders/:id/tracking | Current authorized tracking snapshot |
| POST /api/payments/webhook | Signed provider event |
| POST /api/support/ask | Customer/admin grounded order support |
| POST /api/eval/actors | Explicit evaluation profile only |
| GET /api/eval/dispatch-policy | Aggregate live pressure sample and policy flags; evaluation only |
| GET / | Interactive same-origin evaluation demo; evaluation only |

### Order lifecycle

Create with a unique `Idempotency-Key` scoped to the customer:

```json
{
  "restaurant_id": "550e8400-e29b-41d4-a716-446655440000",
  "delivery_location": {"latitude": 12.98, "longitude": 77.60},
  "items": [{"menu_item_id":"550e8400-e29b-41d4-a716-446655440001","quantity":2}]
}
```

Discover real menu item IDs via the menu endpoint. Price is calculated server-side, and response includes `id`, `status`, `total` (integer minor units; paise in the INR app). Identical retries return the same order; conflicting payload with same key returns 409.

`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`. Only paid orders can be accepted. Restaurant advances to ACCEPTED/READY; assigned rider advances pickup/delivery. Customers may cancel while PLACED; restaurant/admin may cancel before pickup. Admin may advance legal transitions but cannot bypass payment or assigned-rider requirements. Status requests use `{"status":"READY"}`.

Payment: sign the exact raw JSON `{"id":"unique-event-id","type":"payment.succeeded","data":{"order_id":"ORDER_UUID","amount":500}}` with HMAC-SHA256 over `<unix seconds>.<raw body>`. Header: `X-Signature: t=SECONDS,v1=HEX`. Invalid/expired signatures and conflicting event replays are rejected; an identical signed retry is acknowledged without applying payment twice. Amount must equal total.

### Evaluation hook and rider offers

Enable `ENABLE_EVAL_HOOKS=true` only on a disposable evaluation environment. In production also specify `DEPLOYMENT_PROFILE=evaluation`, an independent random JWT secret (32+ characters), and `WEBHOOK_SECRET=whsec_aiopen_r2_test`. In standard production the hook cannot be enabled, and the public webhook secret is rejected at startup. Evaluation endpoints are rate-limited and **must not share a production database**. See [security boundaries](docs/security.md).

```json
{"riders":100,"restaurants":10,"customers":20,"near":{"lat":12.97,"lng":77.59},"rider_capacity":2}
```

Returns `riders:[{id,token,capacity}], restaurants:[{id,token}], customers:[{id,token}]`. Actors have one-hour tokens; one valid menu item per restaurant and pickup/rider coordinates are seeded.

Send rider locations every five seconds with `{"lat":12.97,"lng":77.59}` (also accepts latitude/longitude). GET offers returns `{"offers":[{"offer_id":"UUID","order_id":"UUID",...}]}`. Accept using that `offer_id`. Retry successful accepts safely; a late or unavailable offer returns 409.

### Live tracking

```sh
curl -N -H "Authorization: Bearer CUSTOMER_TOKEN" http://localhost:3000/api/orders/ORDER_UUID/track
```

The stream emits `event: tracking` with a JSON snapshot containing order status, assigned rider ID, latest coordinates, ETA, ETA status/breakdown, and observation timestamp. It closes on terminal order states or when the token expires (checked before emitting each snapshot and on refresh). Reconnect for a current snapshot. The legacy `/tracking/events` path is retained. Browser consumers should use a streaming fetch with a Bearer header (native EventSource does not support custom headers).

### Grounded support

`POST /api/support/ask` body:

```json
{"order_id":"ORDER_UUID","question":"Why is my order late?"}
```

The support service authorizes order ownership before choosing a read-only tool (`get_order_status` or `get_delay_reason`). The server executes the tool and formats the answer from real tracking state, ETA and delay classification. Delay reasons reflect observed stages and operational thresholds, not speculative causes or promised delivery times. The existing evaluator endpoint and tool names are unchanged.

### Customer and restaurant assistants

The signed-in application has two separate read-only assistants. Customers and restaurant partners open the small **Ask Tomato** chat button at the bottom right of their workspace. It stays minimized until opened, retains the latest question and answer during navigation, and clears on sign-out. Customer order support remains available under Support. Both require a revocable application session; evaluator actor JWTs do not grant these additional capabilities.

| Endpoint | Allowed tools |
| --- | --- |
| POST /api/portal/customer/assistant | `get_active_deals`, `find_meals`, `get_order_status`, `get_delay_reason` |
| POST /api/portal/restaurant/assistant | `get_sales_overview`, `get_top_items`, `get_sales_trend`, `get_peak_hours`, `get_discount_suggestions` |

Customer request: `{"question":"Find biryani under ₹200","budget_cents":20000,"dish":"biryani"}`. The optional `order_id` selects an owned order; if omitted, order questions resolve only an unambiguous active order. Restaurant request: `{"question":"Graph my last 30 days","days":30}` or `{"question":"Suggest a 10% discount","discount_percent":10}`. The optional period is 7 or 30 calendar days (India time); discount scenarios accept 1–50%. Currency fields retain integer paise for compatibility. Extra request fields are rejected.

- Customer results contain current, available catalog items from approved pickup-ready restaurants; price limits apply per item, excluding any future fees. Exact price and availability are revalidated at checkout. No ingredient/allergen records exist, so dietary suitability is not inferred.
- Restaurant results use its own paid, delivered application sales (gross, not profit), ranked by quantity or revenue; charts are actual SQL aggregates. Ordering-hour charts use placements. Discount previews use available, non-promoted items and observed low sales volume; fewer than five completed orders are explicitly limited-history scenarios. The assistant never publishes promotions.
- Model mode selects one allowlisted, argument-free tool only. The server sends just a bounded dictionary of task words and the tool schema, not the full question, retrieved records, coordinates, IDs, prices or user-supplied tool arguments. A dictionary is not a general-purpose PII detector: avoid entering confidential text. All query parameters are validated and data access uses the authenticated subject. Provider prose and unknown/nonempty/multiple calls are discarded. No model can issue SQL or perform mutations.
- No model key, provider failure, timeout or exhausted budget: deterministic local tool routing invokes the same authoritative SQL and support tools; `mode` truthfully reports `local` or `model`. No conversation history is sent or stored by this feature. Free-form coverage is deliberately bounded; unsupported requests receive clarification.

#### Activate the optional open-weight model

The configured provider must support HTTPS OpenAI-compatible chat completions, bearer authorization and function calling. The suggested lightweight hosted option is Groq's `openai/gpt-oss-20b` (Apache-2.0 open-weight model). No model runs on the 4 GB Azure VM. Provider availability and quotas depend on the account; check them before enabling. Obtain a key privately at [Groq Console](https://console.groq.com/keys). In the VM's **private** `.env.azure` (or local untracked `.env`), set:

```dotenv
SUPPORT_API_BASE_URL=https://api.groq.com/openai/v1
SUPPORT_MODEL=openai/gpt-oss-20b
# SUPPORT_API_KEY=<enter your private key locally; never commit or share>
SUPPORT_MODEL_RPM=8
SUPPORT_MODEL_RPD=80
```

Set the actual key in the private file, permissions 600 on the VM. Recreate only the API container after merging and deploying this build. Use `config --quiet`, never print the expanded configuration. Test a real assistant question and verify the `Model-assisted` indicator; local mode is the safe fallback and is not proof of successful inference. Defaults without overrides remain the existing OpenAI-compatible configuration, `gpt-5-mini`; the key is optional. Redis atomically caps the shared provider request budget (8/minute, 80/UTC day by default), with two provider calls in flight per API process and a 4.5-second inference deadline. Portal questions are limited to 12/minute/actor. These are application limits, not a guarantee of a free provider plan or a spending cap. Keep any provider billing disabled for the evaluation.

See [assistant boundaries](docs/application.md#grounded-application-assistants) and [architecture](ARCHITECTURE.md) for details.

## Simulator and CI

With local disposable PostgreSQL/Redis and evaluation hooks enabled:

```sh
npm run simulate
# CI workload: SIM_ORDERS=300 SIM_RIDERS=100 npm run simulate
# Optional larger rider limit: SIM_RIDER_CAPACITY=5 npm run simulate
```

Defaults to 200 orders and 100 moving riders; creates actual HTTP orders, signs mock payments, advances statuses, polls/accepts offers, and completes deliveries to release capacity. Checks pending capacity, duplicate acceptance, delivery count and persistent accepted-offer uniqueness, reports p95 dispatch time and cleans up data. This is a synthetic workload, not real-city latency evidence. The existing `npm run loadtest` measures order creation only.

For sustained load and the 50,000-order problem statement, see [benchmark profiles and measurement methodology](docs/benchmark.md). The benchmark drives the real HTTP API from a separate process, supports rate-controlled arrival and closed-loop creation modes, audits persisted capacity overlap and reports API, PostgreSQL and Redis metrics.

For a deployed evaluation stack, use the API-only HTTPS workload (no direct database access):

```powershell
$env:EVAL_BASE_URL = "https://YOUR_ACTUAL_DNS_NAME"
$env:CONFIRM_EVAL_SMOKE = "true"
npm run load:eval
```

Defaults: 300 orders, 100 moving riders, 3 orders/s, 120-second workload deadline. Overrides: `REMOTE_ORDERS`, `REMOTE_RIDERS`, `REMOTE_RATE`, `REMOTE_DEADLINE_SECONDS`, `REMOTE_LAT`, `REMOTE_LNG`. Checks client-observed duplicate/capacity invariants plus final authenticated order reads; reports READY-to-accept p50/p95/p99, arrival lag, throughput and bounded per-endpoint request timing samples. The generated run ID identifies the fixture orders for a separate read-only historical SQL audit. Synthetic deliveries complete quickly and fixtures remain in the isolated database. See the [public HTTPS endurance profile and exact-run SQL audit](docs/benchmark.md#public-https-endurance-profile). Do not run concurrent demo/load sessions in the same area or aim this script at production.

GitHub Actions checks forbidden tracked artifacts, known npm vulnerabilities (fails at high/critical), compile, fresh migrations, race and route compatibility tests, the 300-order scenario, a short paced benchmark, and a disposable HTTPS smoke/load test with bonus policies enabled. The Compose workflow also tests abrupt API death, dependency outages, durable reoffer and actual rider TTL expiry; see [recovery and failure testing](docs/recovery.md). The Dockerfile builds a minimal runtime with compiled TypeScript, static React assets and production dependencies. The isolated Compose workflow also tests a complete signed-in delivery across all four application roles.

## Deployment

For a continuously running evaluation VM with Docker Compose and automatic HTTPS, see the [Azure VM deployment guide](docs/azure-deployment.md).

Build `docker build -t tomato-dispatch .`. Use a long-running container host with PostgreSQL and Redis (or Docker Compose locally), not request-only serverless functions. Set `NODE_ENV=production`, database/Redis URLs, a private JWT secret (32+ characters), and an independent private webhook secret (32+ characters for standard production). Run `npm run migrate` as a release task before starting the application, then expose port 3000 behind TLS. For isolated evaluator deployment use the profile and test webhook secret specified above. Allow streaming responses and disable reverse-proxy buffering. Configure private routing and optional AI credentials separately. Deployment credentials are operator-managed. The public evaluation VM uses the isolated Azure Compose profile linked above.

## Application workspace

Restaurant commerce: approved restaurants can view their own 7/30-day sales, best-selling items and ordering hours, and publish or remove expiring item discounts. Customers discover active deals and receive the current server-calculated INR price at checkout. Restaurant availability controls temporarily stop or resume sales of individual items without deleting them; stale carts are rejected server-side. Money is formatted as ₹ and kept separate from unit quantities. Paid, delivered application orders alone contribute sales; evaluator fixtures are excluded. See [sales analytics and promotions](docs/application.md#sales-analytics-and-promotions).

The task-focused portal adds responsive navigation, real restaurant-uploaded WebP dish photos, a featured menu carousel, a separate cart, customer order support, sales charts, and printable paid receipts. See [portal and photo storage](docs/application.md#task-focused-portal-and-menu-photographs). Restaurant photos are stored in PostgreSQL by migration 022; no additional storage configuration is required.

Customer handoff: app orders remain `PICKED_UP` until the assigned rider requests delivery confirmation within the 250 m GPS perimeter and the owning customer confirms receipt. The backend rechecks fresh proximity and commits completion atomically; the credential-free evaluator contract is preserved. See [customer-confirmed delivery](docs/application.md#customer-confirmed-delivery).

Visit `/app/` for the role-based React application. Provision the first admin privately from the [account setup and application guide](docs/application.md); registration is opt-in for customers, riders and restaurants. Restaurants must be approved by an admin before accessing their workspace; riders and customers use password login. For disposable test logins, follow the documented account creation steps; no default or shared credentials are committed. The evaluator continues to use `/` and the documented hooks without a login. The app is a disposable evaluation-quality foundation, not a real checkout or production identity system.

## Evaluation dashboard and bonus policies

The Azure Compose profile enables `ENABLE_ROUTE_BATCHING=true` and `ENABLE_SURGE_DISPATCH=true`. The normal application defaults both to false so mandatory nearest-rider behavior can be tested independently. Override either flag in the VM's private environment file and recreate the API container to roll back that policy.

Open the evaluation root URL and choose **Run demo** for an automated end-to-end session, or **Create orders** to step through signed mock payments, asynchronous rider offers and simulated route movement yourself. The default walkthrough is **6 orders / 3 riders / 3 zones**; choose **2 orders / 1 rider** for a shorter demonstration or **5 orders / 1 rider** to show larger capacity. Each fleet neighborhood has its own synthetic restaurant, rider and two customers, with pickup origins at least 6 km apart, selected from five recorded Bengaluru road corridors. The dispatch worker still selects and offers to the closest eligible rider. The browser creates synthetic actors, reads each rider’s actual offers and backend route, and subscribes to each customer’s authenticated SSE stream. Accept promptly; offers expire after 30 seconds.

The map leads the walkthrough: **All zones** shows a city overview with separate rider locations; select a rider card to focus on that neighborhood’s route, pickup and dropoffs. Matching route colors and per-zone order groups keep the three deliveries distinct. The session results panel shows verified assignment count, live confirmed delivery count, and the maximum rider load observed at the post-acceptance authenticated order read; after completion it checks paid/delivered and unchanged assignments from final authenticated reads. It is a session-level check, not a historical SQL audit. Planned stops and pending offers remain available in expandable details; technical request timings and support are below the primary view. Starting a new demo resets the presentation/results in memory (it does not delete the retained evaluation fixtures).

The responsive console displays order lifecycle states, accepted active capacity, pending offer expiry timestamps, backend-planned stops, rider coordinates, ETA, the current dispatch-pressure sample and the actual grounded support response. An original, compressed 3D-style scooter courier (helmet and insulated delivery backpack) moves between confirmed synthetic GPS updates. The control room automatically loads visible OpenStreetMap tiles with attribution when a synthetic demo starts; choose **Hide street map** for the no-network coordinate preview. Signed-in users explicitly select **Show street map** before their approximate geographic area is shared with the tile service. Customer tracking and rider route pages use the same renderer with actual authenticated rider positions; customer snapshots expose only their own order’s pickup/dropoff coordinates. The tile service receives the approximate viewport and browser IP (no order IDs or authentication tokens); it is best-effort and intended only for modest evaluation traffic. Full-volume simulator/load tests do not load tiles. The synthetic demo follows solid lines along recorded Bengaluru road geometry derived from OpenStreetMap and OSRM; it submits acknowledged positions on those roads and preserves corners during animation. Five locally bundled fixtures cover all three scenarios without runtime routing requests; see [road fixture source, licensing and limitations](docs/demo-road-fixtures.md). Backend dispatch ordering and ETA remain geographic estimates, and signed-in tracking continues to display actual GPS rather than simulated road movement. Production deployments should use a contracted or self-hosted tile service; see [OSM tile policy](https://operations.osmfoundation.org/policies/tiles/). Google Maps normal API usage requires billing setup; no Google API key is needed here. Rider movement and payments in the control room are simulated. The dispatch metric is the mean client READY-to-accept measurement for session orders (including any manual delay). Browser-observed HTTP P95 uses the most recent 200 measured JSON API calls in the session, excluding readiness/policy polling; it is not backend P95 or fleet telemetry. Historical benchmark evidence is separate.

Tokens stay in browser memory. No real customer details, third-party analytics, tracking cookies or real payments are used. Street maps request attributed external tiles (never send authentication data); synthetic fixtures remain in the isolated database. The dashboard and its static assets are absent when evaluation hooks are disabled. See the [readiness checklist](docs/readiness.md) for design, accessibility, privacy and operational scope.

The Playwright browser smoke runs in CI against a **disposable localhost** Compose stack and verifies desktop/mobile layouts, order lifecycle actions, support and completion. For local Docker testing only, install the development browser once and explicitly opt in:

```bash
npx playwright install --with-deps --only-shell chromium
CONFIRM_DEMO_UI_TEST=true EVAL_BASE_URL=https://localhost npm run test:demo-ui
```

The isolated local HTTPS stack must already be running. Never point this test at the public evaluation service; the browser harness restricts it to loopback.

## Repository structure

| Path | Responsibility |
| --- | --- |
| `src/app.ts`, `src/server.ts` | API composition, worker startup and graceful shutdown |
| `src/config/`, `src/plugins/` | Environment, database/Redis, authentication, errors and limits |
| `src/modules/orders/`, `payments/`, `restaurants/` | Order lifecycle, payment verification, menu and pickup locations |
| `src/modules/dispatch/`, `riders/` | Durable worker, offers, capacity, batching, surge and GEO ingestion |
| `src/modules/support/` | Authorized order support and delay classification |
| `src/modules/assistant/` | Role-bound tool registry, privacy-reduced intent gateway, catalog and discount read models |
| `src/modules/eval/`, `demo/`, `public/` | Evaluation actor seeding and static assets |
| `src/modules/accounts/`, `portal/`, `frontend/` | Application identity, scoped read/action APIs and React role workspaces |
| `database/migrations/` | Ordered schema and database constraints |
| `tests/`, `scripts/` | Unit and integration tests, simulation, benchmarks and historical audit |
| `docs/`, `deploy/`, `.github/workflows/` | Evidence, guides, HTTPS proxy and CI |

## Security and dependency hygiene

- Commit the lockfile and use `npm ci` for repeatable installs; direct npm versions are pinned and Node typings match the Node 24 runtime. CI runs `npm run audit:deps` for known advisories.
- Never commit actual environment files, Azure SSH keys, API tokens, generated reports containing credentials, dependency folders or database backups. The example environment and sanitized benchmark reports are intentionally tracked.
- Standard production refuses public development/evaluation secrets; the isolated evaluator profile deliberately exposes the challenge's mock payment secret and synthetic actor hook.
- Public HTTPS terminates at Caddy; PostgreSQL and Redis remain private to the Compose network. API responses are non-cacheable; JWT and signature headers are redacted from logs.
- See the [security review](docs/security.md) for findings, dependency checks, and production limitations.

## Walkthrough questions

**How do you prevent double assignment?** The worker locks the order, then the rider, and reserves a capacity slot transactionally. Partial unique indexes prevent concurrent pending/accepted offers for one order. Acceptance rechecks the current order state and reservation under the same lock ordering.

**What happens when a rider accepts after 30 seconds?** The database checks wall-clock expiry after locks are acquired. Expired offers cannot assign the order; a late accept gets HTTP 409, and the durable worker reoffers to an eligible rider.

**How do location writes scale?** Five-second rider pings update Redis GEO, freshness TTL, last-seen index and invalidation atomically. PostgreSQL is not queried per location ping. The worker finds nearby candidates through GEO and checks authoritative availability under row locks.

## Scope and trade-offs

Capacity-aware route batching, surge-aware dispatch and Redis-backed endpoint rate limits are included. The bounded route planner estimates geographic distance within the stated constraints, not road-network traffic or global rider scheduling. No claim is made of surge prediction, production payment settlement/refunds, or a 50,000-order/day production SLA without real infrastructure and endurance measurements.

## AI usage log

- Development assistance: architecture, code review, testing, documentation and interface design. Changes are reviewed and tested; generated code is not treated as inherently correct.
- Original illustrative food photograph generated for the portal, optimized to WebP; no restaurant or menu item is misrepresented. See [DESIGN.md](DESIGN.md).
- Runtime: grounded order-support tools have a deterministic local mode and an optional model configuration. No external AI key is committed. Rule-based restaurant analytics, expiring promotions, customer meal/deal recommendations and restaurant insights/discount scenarios are implemented. The optional hosted model is used only for bounded tool selection; provider credentials and live-model verification remain operator-managed. An operator-run Azure smoke reported model mode and tool get_order_status before this change; old benchmark measurements are not a claim of performance for the new variable-capacity scenarios. PR 14 and the assistant implementation used AI-assisted development and test drafting, with server authorization, SQL aggregates and pricing as the source of truth.

UI redesign AI usage: Impeccable guidance informed navigation, motion, responsive layouts and states. Higgsfield was consulted and an image quote approved, but generation was blocked by zero available credits; the existing original illustrative brand photo is reused. No runtime generative image API or generated restaurant photos. The receipt animation was adapted from the user-provided printer example using CSS.
