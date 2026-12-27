# Tomato Live · Dispatch and live tracking

[![Backend CI](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/workflows/backend.yml/badge.svg)](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/workflows/backend.yml)
[![Azure Compose smoke](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/workflows/deployment.yml/badge.svg)](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/workflows/deployment.yml)

API-first delivery dispatch for the Tomato Live backend engineering challenge:
**50,000 orders per day in one city**, asynchronous nearest-eligible-rider
assignment, capacity-safe concurrency, signed payments and customer live tracking.

**Stack:** Node.js 24 · TypeScript · Fastify · PostgreSQL 16 · Redis 7 · React · Docker Compose · Caddy HTTPS

| Start here | Link |
| --- | --- |
| Public entry point (role-based sign-in and registration) | [Tomato application](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/) |
| Administrator walkthrough (password + passkey) | [Live dispatch demo](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/live-demo) |
| API reference | [Swagger UI](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/docs) · [OpenAPI JSON](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/docs/json) · [Contract and examples](docs/api-contract.md) |
| Service checks | [Liveness](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/health) · [Readiness](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/ready) |
| Engineering review | [ARCHITECTURE.md](ARCHITECTURE.md) · [Benchmark evidence](docs/benchmark.md) · [Submission checks](docs/submission-checklist.md) |

The public Azure VM is a disposable **evaluation** environment. Payments and
control-room movement are simulated; do not enter real credentials, customer details
or financial information. The evaluator API is independent of the optional app.

## 1. Evaluation results

Assuming an eight-hour active window, 50,000 / (8 × 3,600) = **1.736 orders/s** on average. Peak arrivals can be higher.

| Observed synthetic workload | Delivered | Workload duration | DB P95 READY → offer | DB P95 READY → accept |
| --- | ---: | ---: | ---: | ---: |
| Local accelerated full lifecycle, 100 arrivals/s | 50,000 / 50,000 | 500.80 s | 305.98 ms | 645.98 ms |
| Public Azure HTTPS, 100 riders, 3 arrivals/s | 300 / 300 | 109.25 s | 283 ms | 6,508 ms |
| Public Azure HTTPS, 100 riders, 3 arrivals/s | 2,700 / 2,700 | 903.14 s | 255 ms | 1,402 ms |

The 300-order cloud workload completed within the requested two minutes. The
2,700-order cloud run processed 127,558 HTTP requests without observed failures;
its historical SQL audit found zero duplicate assignments, rider mismatches or
capacity violations (peak load 2/2). The 50,000-order local lifecycle also passed
its historical audit. These are **previous measured runs**, not new benchmarks of
every subsequent UI or dispatch change. [Methodology, raw reports and SQL audit](docs/benchmark.md).

These tests accelerate delivery; they measure dispatch/API throughput, not
real-world rider travel time, eight-hour endurance, peak production capacity
or a service-level guarantee. First-offer latency excludes rider response;
READY-to-accept includes it.

## 2. Feature status and evaluation mapping

| Brief / points | Implementation | Evidence |
| --- | --- | --- |
| M1 API/auth (10) | HS256 JWT, customer/restaurant/rider/admin, schema validation, role/ownership, common JSON errors, OpenAPI | [Contract](docs/api-contract.md), `authSecurity`, `accountIdentity`, `orderRoutes` |
| M2 lifecycle/idempotency (15) | Legal transitions, payment guard, immutable order prices, unique customer/key, request hash | `orderState`, `orderRoutes`, `orderService` |
| M3 location (10) | Five-second rider GPS producer; Redis GEO + 60s online TTL; stale sweep, no SQL location write | `riderRoutes`, recovery/TTL checks |
| M4 concurrency (20) | Transactional outbox, nearest eligible candidates, 30s expiry/reoffer, order/rider locks and DB uniqueness, configurable capacity | `dispatchOutbox`, `dispatchRace`, `riderOffers`, [load results](docs/benchmark.md) |
| M5 tracking (15) | Authenticated customer SSE, current GPS, refreshed estimated/approximate ETA, reconnect and offline states | `orderTracking`, HTTPS smoke, browser journeys |
| M6 payment (10) | HMAC-SHA256 raw body, ±5-minute timestamp, unique event ID + payload hash, amount check, idempotent valid retry | `paymentWebhook`, HTTPS smoke |
| M7 AI support (10) | `get_order_status` and `get_delay_reason` read real authorized data; operational delay classification, model-selected tools or deterministic fallback | `supportModel`, `dispatchRace`, deployed smoke, [AI guide](docs/ai-provider.md) |
| Engineering (10), G1 / G2 | CI, fresh/repeat migrations, race tests, default 200-order / 100-moving-rider simulator, recovery, backup/restore, HTTPS | [QA checklist](docs/submission-checklist.md), [recovery](docs/recovery.md) |
| Bonus (+30 available) | Route-aware batching (pairs and larger capacity), surge-aware search and Redis rate limiting | `routeBatching.integration`, `dispatchPolicy`, Compose bonus workload |

All listed features are implemented in the repository. The public Azure Compose
profile enables both bonus policies; local defaults use ordinary nearest-first
dispatch. CI also tests the evaluator workload with bonus policies on. This
mapping is evidence for the evaluator, **not a self-awarded score**. Actual
capacity/routing, ETA and model limitations are described in the
[architecture](ARCHITECTURE.md#trade-offs-and-production-boundaries).

## 3. Local setup

Prerequisites: Node.js 24, npm, Git, Docker Engine/Desktop with Compose.
From a terminal on your development machine:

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

PowerShell users: `Copy-Item .env.example .env` instead of `cp`. Do not overwrite
an existing configured environment. Open `http://localhost:3000/docs`; `/health`
and `/ready` verify service and dependencies. `/app/` opens the app. Set
`ENABLE_EVAL_HOOKS=true` in the local `.env` before starting to enable the
synthetic dashboard and evaluator API. Set `ENABLE_CUSTOMER_SIGNUP=true` for the
optional self-registration flow. Keep all test databases isolated.

### Environment configuration

The tracked [`.env.example`](.env.example) is the complete starter template.

| Variable | Local / deployed behavior |
| --- | --- |
| `NODE_ENV`, `PORT` | development, 3000 locally; production behind TLS on Azure |
| `DATABASE_URL`, `REDIS_URL` | Required PostgreSQL URL and Redis URL; private Compose services on Azure |
| `JWT_SECRET` | Generate an independent random secret ≥32 characters for production/evaluation; never commit it |
| `DEPLOYMENT_PROFILE`, `ENABLE_EVAL_HOOKS` | standard / false by default. Azure evaluator: evaluation / true |
| `WEBHOOK_SECRET` | **`whsec_aiopen_r2_test`** for challenge only; standard production requires an independent private secret ≥32 characters |
| `DISPATCH_POLL_MS` | 250 ms polling wait |
| `ENABLE_ROUTE_BATCHING`, `ENABLE_SURGE_DISPATCH` | false locally; true by default in Azure evaluation Compose |
| `APP_PUBLIC_ORIGIN`, `ENABLE_CUSTOMER_SIGNUP`, `TRUST_PROXY_HOPS` | Exact app origin, opt-in signup (all three non-admin roles), one trusted Caddy hop on Azure |
| `ROUTING_BASE_URL`, `ROUTING_PROFILE` | Optional trusted OSRM-compatible routing, default driving; fallback approximate ETA |
| `SUPPORT_API_KEY`, `SUPPORT_API_BASE_URL`, `SUPPORT_MODEL`, `SUPPORT_MODEL_RPM`, `SUPPORT_MODEL_RPD` | Optional private hosted tool selection, shared quotas; [model setup](docs/ai-provider.md) |

The brief's webhook value is a deliberately public mock signing value, not an
actual provider credential. Never deploy an evaluation profile with real data.

## 4. Exact evaluator API contract

Protected endpoints use `Authorization: Bearer TOKEN`. Errors have the shape
`{"error":{"code":"...","message":"...","details":[]}}` (details optional).
All prices/totals are integers in minor currency units (paise in the INR app).

| Method | Exact path | Access / required behavior |
| --- | --- | --- |
| POST | `/api/orders` | Customer; `Idempotency-Key` header; returns `id,status,total` (201) |
| POST | `/api/orders/:id/status` | Authorized party; body `{"status":"READY"}`, returns `id,status,total` |
| GET | `/api/orders/:id` | Order parties/admin; includes `id,status,total,payment_status,assigned_rider_id,items` |
| POST | `/api/riders/:id/location` | Own rider; `{"lat":12.97,"lng":77.59}` every 5s; 204 (long form accepted too) |
| GET | `/api/riders/:id/offers` | Own rider; `{"offers":[{"offer_id":"…","order_id":"…"}]}` (additional metadata included) |
| POST | `/api/riders/:id/offers/:offerId/accept` | Own live offer; late/invalid 409 |
| GET | `/api/orders/:id/track` | Owning customer/admin; authenticated **SSE**, event `tracking` |
| POST | `/api/eval/actors` | Public **only when evaluation hooks enabled**; exact request/response below |
| POST | `/api/payments/webhook` | Signed mock/provider event; exact body and signature below |
| POST | `/api/support/ask` | Owning customer/admin; `{"order_id":"UUID","question":"Where is my order?"}` |
| GET | `/docs` | Public Swagger UI; `/docs/json` raw OpenAPI |

**Test actor hook** — no pre-existing credentials required:

```json
{"riders":100,"restaurants":10,"customers":20,"near":{"lat":12.97,"lng":77.59},"rider_capacity":2}
```

Returns `{"riders":[{"id":"UUID","token":"JWT","capacity":2}],"restaurants":[{"id":"UUID","token":"JWT"}],"customers":[{"id":"UUID","token":"JWT"}]}`.
Each array has the requested length; tokens expire in one hour.
Discover seeded menu items via `GET /api/restaurants/:id/menu`. Order creation:

```json
{"restaurant_id":"RESTAURANT_UUID","delivery_location":{"latitude":12.98,"longitude":77.60},"items":[{"menu_item_id":"MENU_UUID","quantity":1}]}
```

Use actual UUIDs and a fresh idempotency key. Same key/body returns the same
order and stored total; different body with the same key returns 409.

**Payment webhook** — signature is computed over the actual transmitted raw body:

```json
{"id":"unique-event-id","type":"payment.succeeded","data":{"order_id":"ORDER_UUID","amount":500}}
```

Header: `X-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>`.
Use the order's exact total for amount. Forged/stale signatures are rejected;
a valid identical retry is acknowledged with `duplicate:true` **without
double-processing**, while conflicting replays are rejected.

**Order states:** PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED.
Payment must succeed before ACCEPTED. Customer may cancel from PLACED;
restaurant/admin may cancel before pickup. Terminal states cannot transition.
App-only receipt confirmation is separate from evaluation status transitions.

**Tracking** example:

```sh
curl -N -H "Authorization: Bearer CUSTOMER_TOKEN" http://localhost:3000/api/orders/ORDER_UUID/track
```

For full examples, response fields, ownership, helper APIs and exact AI tools,
see [API contract](docs/api-contract.md). App-specific APIs are listed in
[application guide](docs/application.md#api-additions).

## 5. Test logins and workflows

**No shared or real passwords are published in Git.** Evaluators can immediately
obtain disposable role JWTs with `POST /api/eval/actors`, without an app account. The browser control room requires an authenticated administrator. The app uses separate, credential-backed accounts:

| Role | How to test the app | Workflow |
| --- | --- | --- |
| Customer | Create an account → Order food; use disposable email/password; attest 18+ | Browse approved restaurants, order and mock-pay, track assigned rider on street map (opt-in), confirm receipt, print paid bill, ask support/deals |
| Restaurant | Create an account → Restaurant; disposable credentials; wait for admin approval | Set pickup location, add menu and WebP photos, edit prices, mark availability, accept paid orders, mark READY, discounts, own sales analytics and AI |
| Rider | Create an account → Deliver food; disposable credentials; attest 18+ | Set personal capacity (1–10; default 2), enable GPS (every 5s), accept/decline offers, pickups, route and delivery request |
| Admin | Operator provisions privately and enrolls a passkey | Approve restaurant applicants, inspect application summaries/orders and open Live dispatch demo; password **and** passkey required |

Use separate browser profiles/incognito contexts for each role. To test admin
or approve a restaurant, follow the [private local or VM provisioning instructions](docs/application.md#start-and-provision);
no privileged password, WebAuthn enrollment code or token is pre-seeded.
The app delivery flow requires an assigned rider within 250m (including reported
accuracy), a fresh GPS fix and customer confirmation; only then becomes DELIVERED.
This **does not change** the evaluator contract.

### Walkthrough (recommended)

1. Sign in as a provisioned administrator with your passkey, then open **Live dispatch demo** from the admin overview (or visit [`/live-demo`](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/live-demo)).
   Select **6 orders · 3 riders · 3 zones**, then **Run demo**.
2. Observe Pay & prepare → Accept offers → Drive route. The real backend
   processes synthetic orders and signed payments. Switch from All zones to a
   rider card for the recorded Bengaluru road route, pickup and dropoffs.
3. Show Session results: verified assignment count, delivered count and peak
   assigned load. The scenario verifies final authenticated reads; it is not the
   historical SQL audit. Ask Where is my order? / Why is it late? for a selected order.
4. Open Swagger and demonstrate any required endpoint. The separate app shows
   the real rider GPS stream and customer handoff instead of road replay.

[Detailed walkthrough and maps](docs/demo-walkthrough.md) ·
[Role journeys and test account setup](docs/application.md).

## 6. Test and simulate

Use a disposable **local** PostgreSQL/Redis database for these commands:

```bash
npm run typecheck
npm run build
npm run audit:deps
npm run migrate
npm run migrate          # no-op on a managed database
npm test
npm run simulate         # default: 200 orders, 100 moving riders
```

For the evaluator scale, Bash: `SIM_ORDERS=300 SIM_RIDERS=100 npm run simulate`.
PowerShell: `$env:SIM_ORDERS="300"; $env:SIM_RIDERS="100"; npm run simulate`.
The simulator uses the actual HTTP lifecycle, signed payments, pings and offer
acceptance, validates invariants and cleans up local fixtures. Change
`SIM_RIDER_CAPACITY` to test a larger capacity. `npm run loadtest` measures only
creation; `npm run benchmark` measures paced/closed-loop full lifecycle with a
historical SQL audit (see [benchmark guide](docs/benchmark.md) before running).

For the disposable **public evaluator** only, on your local Node 24 checkout:

```powershell
$env:EVAL_BASE_URL = "https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com"
$env:CONFIRM_EVAL_SMOKE = "true"
npm run smoke:eval
npm run load:eval
```

The smoke creates one fixture, exercises the contract, signed payment, dispatch,
SSE/ETA and grounded support. Load defaults to 300 orders, 100 riders, 3/s,
120-second workload deadline; outputs a run ID for [historical SQL audit](docs/benchmark.md#public-https-endurance-profile).
Remote fixtures are retained. Do not run against production or concurrently with
a walkthrough in the same area.

Both CI workflows use disposable services. Backend CI checks install and known
advisories, tracked ignored files, typecheck/build, migrations, schema/contract,
tests, 300-order simulator and paced benchmark. Compose CI exercises actual HTTPS,
all four role journeys plus demo browser smoke, bonus-policy load, DB audit,
API/dependency outage recovery, rider TTL and backup/restore.
[CI evidence and remaining submission checks](docs/submission-checklist.md).

## 7. Deployment and database migrations

[Azure deployment/runbook](docs/azure-deployment.md) covers the continuously
running Docker Compose VM, Caddy DNS/TLS, private secrets, health checks and backup.
The API/worker is one deployable (not serverless). PostgreSQL and Redis are
private, Caddy exposes 80/443, and role apps share the API origin.

The deployed Compose API runs `npm run migrate` before startup. Migrations are
ordered, transactionally recorded in `schema_migrations` and serialized by an
advisory lock. Existing volumes remain intact on rebuild. Never run
`docker compose down -v` on the live environment or manually edit applied
migrations. For legacy unmanaged databases, follow the
[migration and recovery procedure](ARCHITECTURE.md#migrations-and-release-safety);
back up and verify existing schema before any baseline.

## 8. Technical review and repository guide

The queue, transaction boundaries, ER diagram, state/sequence diagrams,
security model, storage, scalability and trade-offs are in **[ARCHITECTURE.md](ARCHITECTURE.md)**.

| Path | Responsibility |
| --- | --- |
| `src/app.ts`, `src/server.ts`, `src/config`, `src/plugins` | HTTP composition, worker lifecycle, environment, datastore connections, authentication, errors and limits |
| `src/modules/orders`, `payments`, `restaurants` | Order state, pricing, payment, tracking, handoff, menu and analytics |
| `src/modules/dispatch`, `riders` | Durable queue, reservations/accepts, routing, surge, GEO and capacity |
| `src/modules/support`, `assistant` | Grounded order tools, delay classification, role-bound read-only assistants |
| `src/modules/accounts`, `portal`, `frontend` | App identity, scoped APIs and role dashboards |
| `src/modules/eval`, `demo`, `public` | Evaluator hook and interactive dashboard |
| `database/migrations`, `tests`, `scripts` | Schema, tests, simulation and audit tooling |
| `docs`, `deploy`, `.github/workflows` | Evidence, runbooks, HTTPS and CI |

**Walkthrough answers:** double assignment is prevented by order-first + rider-row
locks and partial unique indexes for pending/accepted offers; capacity includes
both active orders and unexpired reservations. A late accept rechecks wall time
after locks, returns 409, and the durable worker reoffers. Location pings update
Redis GEO, TTL and Pub/Sub atomically; positional updates avoid SQL writes.
Read [architecture](ARCHITECTURE.md#dispatch-correctness-and-concurrency) for exactly how. Application pings also check revocable sessions with an indexed SQL read.

## 9. AI usage log

| Use | Scope / verification |
| --- | --- |
| Development | ChatGPT/Codex assistance with architecture, implementation, review, migration/test design, benchmark scripts, documentation and interface; code reviewed through PRs and CI. |
| Runtime support | Grounded tools `get_order_status`, `get_delay_reason`; server executes authorized reads and deterministic answers. Optional provider selects one allowlisted tool; no invented status. Live Azure acceptance on 27 Dec observed model selection of both exact support tools; CI uses safe local/mocked provider modes. |
| Customer / restaurant AI | Customer tools for live order support, current deals and meal discovery; restaurant tools for own actual aggregate sales, trends, peak hours and discount scenarios. No autonomous writes or raw tenant data sent to model. [Exact tool names and payloads](docs/api-contract.md#customer-and-restaurant-assistants). |
| Design / assets | Impeccable guidance for responsive navigation, animation and states; original illustrative food photo (WebP) reused, Higgsfield consulted but new hero generation blocked by insufficient credits. Original scooter courier; no copied proprietary assets or generated restaurant photos. Receipt treatment adapted from user-provided example. |

[Security and repository hygiene](docs/security.md) · [UI design](DESIGN.md) ·
[Readiness and limitations](docs/readiness.md).
