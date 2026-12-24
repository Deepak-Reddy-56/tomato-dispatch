# Tomato Dispatch Backend

Node.js 24 / TypeScript / Fastify, PostgreSQL 16 and Redis 7. API-first food delivery dispatch, payment verification, authenticated live tracking and grounded order support.

## Run locally

Copy `.env.example` to `.env`, then:

```sh
docker compose up -d postgres redis
npm ci
npm run migrate
npm run dev
```

Use `http://localhost:3000/docs` for OpenAPI, `/health` for liveness and `/ready` for database/Redis readiness. Run `npm run typecheck`, `npm run build` and `npm test` against **disposable local databases**. Tests create and clean their own actors/orders.

Migrations are transactional, ordered, recorded by filename, and serialized with a PostgreSQL advisory lock. For an existing database where all migrations through 013 were applied manually, back it up and verify its schema first. Then run `npm run migrate -- --baseline-through=013_dispatch_outbox_database_polling.sql` once. This records your confirmed migration history (it does not validate old schema contents) and applies 014 onward. Never baseline a fresh or partially migrated database.

## Architecture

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
- The worker polls every second with bounded parallelism. Multiple workers can discover the same job safely: order locks use `FOR UPDATE SKIP LOCKED`, and all order mutations take the order lock first.
- A pending offer reserves one unit of rider capacity. A rider-row lock serializes reservations and acceptance across *different* orders. Capacity is active assignments (READY or PICKED_UP) plus unexpired pending offers. Partial unique indexes enforce one pending and one accepted offer per order. Delivered/cancelled orders release capacity.
- Nearest-first Redis GEO discovery starts at 2 km and expands to 20 km. Contended rider rows may be skipped in favor of another eligible rider. Each offer expires after 30 seconds; database wall time is rechecked after lock acquisition. Late accepts return 409, not a duplicate assignment. Declines/expiry trigger reoffer; a 60-second cooldown avoids repeatedly targeting the same rider.
- Rider pings write only Redis: GEO, a 60-second online key, last-seen sorted set and location invalidation are updated atomically. An atomic sweep removes stale GEO members. No relational query is made per ping. Tracking refreshes from authoritative state on invalidation and every 15 seconds, so Pub/Sub loss is recoverable. One subscriber per API process, not per connection. Slow consumers are disconnected.
- Route ETA uses a configured private OSRM-compatible router (cached); otherwise a distance-based estimate with a 1.3 detour factor and 25 km/h assumed speed is labeled `approximate`. No external routing provider is configured by default. ETA is unavailable when assignment/coordinates/freshness are missing. It is not a traffic forecast.

## API contract

JWT in `Authorization: Bearer TOKEN` for protected endpoints. Roles: customer, restaurant, rider, admin. Actor tokens used for testing are issued by the evaluation hook; production identity provisioning is external to this service. Errors use `{"error":{"code":"...","message":"...","details":[]}}` (details optional).

| Method and path | Role / purpose |
| --- | --- |
| POST /api/orders | Customer; required Idempotency-Key |
| GET /api/orders/:id | Order parties or admin |
| POST /api/orders/:id/status | Authorized state transition |
| GET /api/restaurants/:id/menu | Discover actual menu item IDs |
| PUT /api/restaurants/:id/location | Restaurant pickup coordinates |
| POST /api/riders/:id/location | Own rider position |
| GET /api/riders/:id/offers | Own pending offers |
| POST /api/riders/:id/offers/:offerId/accept | Own live offer |
| POST /api/riders/:id/offers/:offerId/decline | Own live offer |
| GET /api/orders/:id/track | Customer/admin SSE |
| GET /api/orders/:id/tracking | Current authorized tracking snapshot |
| POST /api/payments/webhook | Signed provider event |
| POST /api/support/ask | Customer/admin grounded order support |
| POST /api/eval/actors | Explicit evaluation profile only |

### Order lifecycle

Create with a unique `Idempotency-Key` scoped to the customer:

```json
{
  "restaurant_id": "550e8400-e29b-41d4-a716-446655440000",
  "delivery_location": {"latitude": 12.98, "longitude": 77.60},
  "items": [{"menu_item_id":"550e8400-e29b-41d4-a716-446655440001","quantity":2}]
}
```

Discover real menu item IDs via the menu endpoint. Price is calculated server-side, and response includes `id`, `status`, `total` (integer cents). Identical retries return the same order; conflicting payload with same key returns 409.

`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`. Only paid orders can be accepted. Restaurant advances to ACCEPTED/READY; assigned rider advances pickup/delivery. Customers may cancel while PLACED; restaurant/admin may cancel before pickup. Admin may advance legal transitions but cannot bypass payment or assigned-rider requirements. Status requests use `{"status":"READY"}`.

Payment: sign the exact raw JSON `{"id":"unique-event-id","type":"payment.succeeded","data":{"order_id":"ORDER_UUID","amount":500}}` with HMAC-SHA256 over `<unix seconds>.<raw body>`. Header: `X-Signature: t=SECONDS,v1=HEX`. Invalid/expired signatures and conflicting event replays are rejected; an identical signed retry is acknowledged without applying payment twice. Amount must equal total.

### Evaluation hook and rider offers

Enable `ENABLE_EVAL_HOOKS=true` only on a disposable evaluation environment. In production also specify `DEPLOYMENT_PROFILE=evaluation`, an independent random JWT secret (32+ characters), and `WEBHOOK_SECRET=whsec_aiopen_r2_test`. In standard production the hook cannot be enabled. Evaluation endpoints are rate-limited and **must not share a production database**.

```json
{"riders":100,"restaurants":10,"customers":20,"near":{"lat":12.97,"lng":77.59},"rider_capacity":2}
```

Returns `riders:[{id,token,capacity}], restaurants:[{id,token}], customers:[{id,token}]`. Actors have one-hour tokens; one valid menu item per restaurant and pickup/rider coordinates are seeded.

Send rider locations every five seconds with `{"lat":12.97,"lng":77.59}` (also accepts latitude/longitude). GET offers returns `{"offers":[{"offer_id":"UUID","order_id":"UUID",...}]}`. Accept using that `offer_id`. Retry successful accepts safely; a late or unavailable offer returns 409.

### Live tracking

```sh
curl -N -H "Authorization: Bearer CUSTOMER_TOKEN" http://localhost:3000/api/orders/ORDER_UUID/track
```

The stream emits `event: tracking` with a JSON snapshot containing order status, assigned rider ID, latest coordinates, ETA, ETA status/breakdown, and observation timestamp. It closes on terminal order states. Reconnect for a current snapshot. The legacy `/tracking/events` path is retained. Browser consumers should use a streaming fetch with a Bearer header (native EventSource does not support custom headers).

### Grounded support

`POST /api/support/ask` body:

```json
{"order_id":"ORDER_UUID","question":"Why is my order late?"}
```

The support service authorizes order ownership before choosing a read-only tool (`get_order_status` or `get_delay_reason`). Set `SUPPORT_API_KEY` for OpenAI function calling and optionally `SUPPORT_MODEL` (default `gpt-5-mini`). The model selects intent only; it receives no order records, tokens or coordinates. The server executes the authorized tool and deterministically formats the answer from the result, preventing invented status/ETA. Without credentials or on provider failure, a local intent selector invokes the same tools; `mode` indicates model/local. Delay classification reports observed stages and operational thresholds, not speculative causes or promised delivery times.

## Simulator and CI

With local disposable PostgreSQL/Redis and evaluation hooks enabled:

```sh
npm run simulate
# CI workload: SIM_ORDERS=300 SIM_RIDERS=100 npm run simulate
```

Defaults to 200 orders and 100 moving riders; creates actual HTTP orders, signs mock payments, advances statuses, polls/accepts offers, and completes deliveries to release capacity. Checks pending capacity, duplicate acceptance, delivery count and persistent accepted-offer uniqueness, reports p95 dispatch time and cleans up data. This is a synthetic workload, not real-city latency evidence. The existing `npm run loadtest` measures order creation only.

For sustained load and the 50,000-order problem statement, see [benchmark profiles and measurement methodology](docs/benchmark.md). The benchmark drives the real HTTP API from a separate process, supports rate-controlled arrival and closed-loop creation modes, audits persisted capacity overlap and reports API, PostgreSQL and Redis metrics.

GitHub Actions runs compile, fresh migrations, tests, the 300-order scenario and a short paced benchmark. The Dockerfile builds a minimal runtime with compiled TypeScript and production dependencies.

## Deployment

Build `docker build -t tomato-dispatch .`. Use a long-running container host with PostgreSQL and Redis (or Docker Compose locally), not request-only serverless functions. Set `NODE_ENV=production`, database/Redis URLs, private JWT secret, and webhook secret. Run `npm run migrate` as a release task before starting the application, then expose port 3000 behind TLS. For isolated evaluator deployment use the profile and test webhook secret specified above. Allow streaming responses and disable reverse-proxy buffering. Configure private routing and optional AI credentials separately. For a zero-cost, isolated deployment on Render, use the included [Blueprint and deployment guide](docs/deployment.md). Run `npm run smoke:eval` against the resulting URL before submission. Hosting credentials are required to provision actual services; free-tier cold starts and database expiry apply.

## Scope and trade-offs

Capacity-aware concurrent delivery and endpoint rate limits are included. No claim is made of route-optimal batching, surge prediction, production payment settlement/refunds, or a 50,000-order/day production SLA without real infrastructure and endurance measurements.
