# Tomato Live — architecture

See the [README](README.md) for submission entry points, setup and measured results,
[API contract](docs/api-contract.md) for exact endpoint and payload details, and
[QA checklist](docs/submission-checklist.md) for verification status.
See [application guide](docs/application.md) for account enrollment, security
boundaries and role-specific application workflows.

## Deployment and request flow

```mermaid
flowchart LR
    U[React application or evaluation client] -->|HTTPS| C[Caddy]
    C --> F[Fastify API]
    P[Mock signed payment provider] --> F
    F -->|Transactions| DB[(PostgreSQL)]
    F -->|GPS, rate limits, challenges| R[(Redis)]
    DB -->|Durable outbox| W[Async dispatch worker]
    W -->|Nearest online riders| R
    W -->|Offer and assignment transactions| DB
    F --> H[SSE tracking hub]
    R -->|Pub/Sub invalidations| H
    H -->|Authenticated order events| U
    F --> S[Grounded order and portal assistants]
    S -->|Task words only; no records| M[Optional hosted intent model]
    S --> DB
    S --> R
```

One deployable exposes API and application assets; the dispatch worker polls
the durable outbox asynchronously, never assigning inside the HTTP status
request. PostgreSQL and Redis are only reachable on the private Compose network.
Caddy serves HTTPS and proxies requests. The evaluator has its documented
actor-token interface and the app has separate credential-backed sessions.

## Data model

```mermaid
erDiagram
    ACTORS ||--o| ACCOUNT_CREDENTIALS : "application identity"
    ACCOUNT_CREDENTIALS ||--o{ ACCOUNT_SESSIONS : "refresh families"
    ACCOUNT_SESSIONS ||--o{ ACCOUNT_REFRESH_HISTORY : "consumed hashes"
    ACCOUNT_CREDENTIALS ||--o| ACCOUNT_PASSKEYS : "admin credential"
    ACCOUNT_CREDENTIALS ||--o| ACCOUNT_ENROLLMENT : "admin enrollment"
    ACTORS ||--o| RIDERS : "capacity"
    ACTORS ||--o| RESTAURANT_LOCATIONS : "pickup"
    ACTORS ||--o{ MENU_ITEMS : "restaurant"
    ACTORS ||--o{ ORDERS : "customer / restaurant"
    ACTORS |o--o{ ORDERS : "assigned rider"
    MENU_ITEMS ||--o| MENU_ITEM_PHOTOS : "current image"
    MENU_ITEMS ||--o{ ORDER_ITEMS : "catalog reference"
    ORDERS ||--|{ ORDER_ITEMS : "price snapshots"
    ORDERS ||--o{ PAYMENT_EVENTS : "signed events"
    ORDERS ||--o{ DISPATCH_OFFERS : "offer history"
    RIDERS ||--o{ DISPATCH_OFFERS : "reserved offers"
    ORDERS ||--o| DISPATCH_OUTBOX : "dispatch work"
    ORDERS ||--o| DELIVERY_HANDOFFS : "customer confirmation"
    RIDERS ||--o{ DELIVERY_HANDOFFS : "requested handoffs"
```

- `orders`: authoritative status, payment state, total in integer minor units (paise for INR),
  idempotency key scoped to customer, assigned rider, delivery coordinates.
- `delivery_handoffs`: one current request per application order, expiring request ID and customer confirmation timestamp. The order row lock serializes requests, confirmations and status changes. Application orders persist their confirmation requirement at creation; evaluator orders retain the original status contract. New dispatch reservations and accepts match application orders to application riders, and evaluator orders to credential-free riders.
- `dispatch_offers`, `riders`, `dispatch_outbox`: candidate offers, expiry,
  capacity, and durable retry scheduling. A partial unique index enforces one
  pending and one accepted offer per order; transactional row locks and capacity
  checks serialize competing accepts.
- `account_credentials`: normalized unique email, salted password hash, age
  attestation metadata, approval status and administrator approval audit fields.
  Admin WebAuthn is separate from customer/rider/restaurant password sessions.
  Pending restaurant accounts receive no JWT or refresh cookie.
- `account_sessions` and `account_refresh_history`: hashed opaque tokens,
  stable family IDs, absolute expiry and replay revocation.
- Redis location GEO index, online TTL keys and Pub/Sub notifications are
  transient. The latest position is not written to PostgreSQL on every ping.
  Handoff-specific location evidence is independently TTL-bound to 20 seconds;
  its accuracy and age are not exposed in public read models.

## End-to-end workflow

The dispatch API has one authoritative state machine. Payment and dispatch
assignment are independent facts; a rider offer does not advance the food state.

```mermaid
stateDiagram-v2
    [*] --> PLACED: Customer creates order
    PLACED --> ACCEPTED: Own restaurant or admin; payment SUCCEEDED
    ACCEPTED --> READY: Own restaurant or admin; enqueue work
    READY --> PICKED_UP: Assigned rider or admin; assigned rider required
    PICKED_UP --> DELIVERED: Evaluator rider or admin; app customer handoff
    PLACED --> CANCELLED: Owner / restaurant / admin
    ACCEPTED --> CANCELLED: Restaurant / admin
    READY --> CANCELLED: Restaurant / admin; expire pending offer
    DELIVERED --> [*]
    CANCELLED --> [*]
```

```mermaid
sequenceDiagram
    participant C as Customer
    participant A as Fastify API
    participant D as PostgreSQL
    participant P as Payment provider
    participant K as Restaurant
    participant W as Outbox worker
    participant R as Redis
    participant B as Rider
    C->>A: POST /api/orders + Idempotency-Key
    A->>D: TX price snapshot + unique order/key
    D-->>A: Commit
    A-->>C: 201 id, status, total
    P->>A: POST /api/payments/webhook + X-Signature
    A->>D: TX verify total, unique event, mark SUCCEEDED
    K->>A: POST status ACCEPTED
    A->>D: TX payment guard + transition
    K->>A: POST status READY
    A->>D: TX transition + dispatch_outbox
    A-->>K: 200 READY; no rider search here
    W->>D: Poll due uncompleted jobs
    W->>R: GEOSEARCH nearest + online TTL
    W->>D: TX lock order then rider; reserve offer for 30s
    B->>A: GET offers
    A-->>B: offer_id, order_id, expires_at
    B->>A: POST offer accept
    A->>D: TX lock, verify expiry/load, assign and finish job
    A->>R: Post-commit order invalidation
    C->>A: GET /api/orders/:id/track (SSE)
    A-->>C: Authorized tracking snapshot
    loop Foreground rider pings every 5 seconds
        B->>A: POST location
        A->>R: MULTI GEO + TTL + last seen + publish
        R-->>A: Invalidation
        A-->>C: Fresh location, order state and ETA
    end
    B->>A: POST status PICKED_UP
    alt Credential-free evaluator order
        B->>A: POST status DELIVERED
    else Application order
        B->>A: POST delivery-request within geofence
        C->>A: POST delivery-confirmation
        A->>D: TX recheck proximity/request + DELIVERED
    end
    A-->>C: Terminal event and stream closes
```

### Module boundaries and responsibilities

| Module | Responsibility | Authoritative state |
| --- | --- | --- |
| Orders and payments | Validate commands, pricing, ownership, idempotency, state transitions, signed provider events | PostgreSQL order/item/payment rows |
| Dispatch worker / offer service | Find due work, nearest candidates, reservations, expiry/reoffer, route and surge policy | PostgreSQL outbox, offers and assignments; Redis GEO for discovery |
| Riders | Carrying capacity and location endpoint | SQL capacity; Redis last-known position and TTL |
| Tracking hub / service | Authorized snapshot, ETA, streaming fanout and reconnect | Committed SQL state + fresh Redis; Pub/Sub is an invalidation only |
| Accounts / portal | Registration, sessions, role-scoped workspace and handoff | PostgreSQL credentials, sessions, approvals, handoffs; Redis limits/challenges |
| Support / assistant | Select allowlisted read-only tool; server-owned queries and factual output | Authorized snapshot/aggregates and public catalog only |
| Evaluation / demo | Credential-free evaluator actor hook; administrator-only browser control room | Isolated synthetic database; recorded route replay in browser |

### Order creation and payment invariants

1. Validate UUIDs, delivery coordinates, quantity, restaurant/menu relationships
   and a nonempty Idempotency-Key (maximum 255 characters). Price from active,
   available menu rows, not supplied totals. Ordered shared row locks serialize
   pricing with restaurant availability and promotion changes.
2. In one transaction, hash the normalized request, check customer-scoped key,
   insert the order and immutable item snapshots. The unique constraint
   serializes competing inserts; fetch the committed winner and compare hashes.
   The same key/body returns the stored total, different body yields 409.
3. Authenticate the payment webhook using the exact raw bytes, ±300-second
   timestamp tolerance and constant-time HMAC comparison. Take the order row
   lock, require amount == total, insert unique event ID + payload hash and mark
   payment SUCCEEDED in the same transaction. Valid identical retries are
   acknowledged with no new effect; forged/stale signatures and conflicting
   event reuse are rejected. The webhook never changes the order's food status.
4. Status requests lock the order and enforce the state table, actor ownership,
   successful payment before ACCEPTED and assigned rider before PICKED_UP.
   READY commits its outbox row atomically. Cancellation expires a pending offer,
   completes queued work and frees any assigned active slot. Terminal states
   cannot be advanced; app handoff forbids status-only DELIVERED.

## Dispatch correctness and concurrency

**PostgreSQL is the correctness boundary**; Redis does not own reservations or
assignments. The worker is started in `src/server.ts`, separately from the
HTTP application. The status route merely writes the order and outbox.
By default one cycle runs, schedules the next after 250 ms, reads up to 50 due
jobs, and processes up to 4 in parallel. A crash does not erase pending work.

- Scan due outbox rows using a partial index. Multiple workers may see a job;
  each attempts the order lock with `FOR UPDATE SKIP LOCKED`. Only an
  unassigned READY order whose outbox is incomplete can reserve a rider.
- Expire previous offers under the order lock; if no active offer remains,
  query Redis `GEOSEARCH WITHDIST ASC` beginning at 2 km, widening through
  5, 10 and 20 km on retries. A 100-candidate window doubles as needed; full,
  offline, cooldown and other-profile riders are filtered. Verify online TTL
  and database load again **under the rider lock**; locked riders may be skipped.
- Maintain the invariant
  **active READY/PICKED_UP assignments + unexpired PENDING offers ≤ rider.capacity**.
  Every new offer locks the rider row and re-counts. Reserve before offering;
  do not wait for acceptance to consume capacity. Offer time is database wall
  time after locks, expires exactly 30 seconds later.
- Accept locks the order, its offer and the rider; verifies ownership, state,
  profile, online TTL, capacity and **expiry using clock_timestamp() after
  lock acquisition**. The pending reservation becomes an accepted assignment
  in a single transaction with `orders.assigned_rider_id` and outbox completion.
  The same already accepted offer may be retried without changing assignment;
  unavailable/late acceptance returns HTTP 409. Any decline schedules immediate
  retry; expiry schedules another eligible candidate (60s cooldown for the same
  order/rider); no candidates means a 2s retry with radius expansion.
- Capacity is persistent and user controlled: application riders set 1–10
  via PATCH /api/riders/:id/capacity; evaluator hook accepts 1–100. A reduction
  locks the same rider row and refuses values below current active + reserved
  load. Cancelling or delivering releases the active load. No hard-coded
  two-order limit; capacity counts orders, not line-item quantities or weight.
- Unique constraints independently prohibit two pending and two accepted
  offers for one order. There is no code path that clears a confirmed assignment
  to offer it to another rider. Row locks prevent separate transactions from
  creating capacity violations; the unique indexes are the last line of
  defense for one-order uniqueness, not a SQL aggregate capacity constraint.

```mermaid
sequenceDiagram
    participant A as Worker A
    participant B as Worker B
    participant D as PostgreSQL
    participant R as Rider
    A->>D: Lock READY order A
    B->>D: Lock READY order B
    A->>D: Lock rider; count active + reserved
    B->>D: Try same rider lock
    D-->>B: Busy; skip this candidate
    A->>D: Insert PENDING offer; commit
    R->>D: Accept via API, lock order/offer/rider
    D-->>R: If fresh, convert reservation to assignment
    Note over D,R: Expired or unavailable = 409, no assignment
```

Single order and rider lock ordering avoids competing assignment races.
Capacity reductions take only the rider lock, do not try to acquire order locks.
Concurrent terminal status updates only decrease load, so they cannot allow
overbooking. No external routing/AI calls occur inside dispatch; Redis
candidate reads are inside the reservation transaction and can cause latency
under dependency failure. A permanently silent assigned rider is shown stale;
automatic reassignment after an accepted offer or rider incident is intentionally
not implemented (would require a cancellation/recovery policy).

### Location, realtime and ETA

At 100 online riders, five-second pings mean ~20 pings/s; at 10,000 they
would mean ~2,000/s, independent of order-arrival rate. Each **evaluator**
location ping makes no PostgreSQL query; application pings also perform the
indexed revocable-session authorization read, but no SQL location write.
Redis MULTI/EXEC updates the GEO sorted set `riders:locations`, last-seen
sorted set `riders:last-seen`, `riders:online:<id>` with 60s expiration, optional
private application delivery-proof key and publishes the rider invalidation.
A bounded Lua sweep removes expired members only when the online key is
absent, preventing a race with new pings. TTL is authoritative (not the sweep).
Redis's indexed geographical lookup avoids scanning the whole city.

A shared per-process Redis subscriber pattern-dispatches invalidations to
authorized SSE listeners. Each stream reads committed order state and latest
fresh rider position, refreshes on order/rider changes and every 15s during
quiet periods, coalesces concurrent notifications, and closes for terminal
state, expiry/revocation or backpressure. Pub/Sub is not a durable event log;
periodic/reconnect snapshots repair missed events. The Redis connection
count doesn't grow per customer, although SQL snapshot queries and SSE sockets
still scale with active subscriptions. Customer maps interpolate confirmed
positions only, with a textual fallback and explicit street-tile opt-in.

For a single order before pickup, ETA is rider → restaurant → customer; after
pickup, rider → customer. Optional trusted OSRM-compatible routing uses a
2.5s timeout and 30s Redis cache of rounded coordinate/direction keys.
Otherwise distance × 1.3 / 25 km/h yields an explicitly approximate ETA,
rounded up in minutes. Route-batched ETA uses the accepted stop plan including
intervening stops. No estimate when the rider is unavailable, order not in
delivery stage or necessary coordinates missing. Not a traffic prediction;
the road-following evaluation animation is recorded geometry, not a live router.

### Bonus dispatch policies

- **Batching:** exact pickup-before-dropoff sequences for up to two commitments;
  deterministic bounded nearest-eligible-stop selection for larger batches.
  Check assigned and pending commitments, at least 100m estimated savings over
  separate trips, and bounded detour for each order under rider lock.
  Order delivery and pickup sequence is exposed by the rider route API.
- **Surge-aware:** bounded sampling of up to 100 due jobs and 16 zones, with
  up to 100 nearby riders per zone. Ratio = demand / max(1, free slots);
  ratios ≥2 and ≥4 widen initial radius to 5 and 10km respectively. Jobs
  aged ≥30s retain priority. Pressure sampling failure falls back to normal
  due-time ordering. No surge price or demand forecasting.
- **Rate limits:** fixed windows in Redis, atomic increment and expiry; actor
  scoped on authenticated routes, IP scoped on public hooks. Examples:
  10 evaluator actor creations/min/IP, 120 pings/min/rider, 30 support asks/min,
  signup/MFA/login and image/commerce limits. Limits are not an edge WAF.

## Migrations and release safety

| Migration range | Purpose / migration considerations |
| --- | --- |
| 001–006 | Actor/menu/order/line schemas, customer-idempotency constraint and payment-event identity |
| 007–012 | Rider assignment/capacity, outbox, offers, pickup/delivery coordinates; require delivery coordinates on new orders, preserve legacy rows |
| 013–015 | Database-polling queue, offer history/reoffer and one accepted offer per order, status stage-age backfill |
| 016–018 | Credentials/session ledger, session invalidation and admin passkey hardening, partner approval (existing accounts remain approved) |
| 019 | Application customer-confirmed handoff policy; backfill credential-backed customer orders without rewriting delivery status |
| 020–022 | Promotions/base price snapshot, independent availability flag, versioned bounded WebP bytes separated from hot menu rows |

The migration runner `scripts/migrate.mjs` sorts names, uses a PostgreSQL
session advisory lock, records each successful file in `schema_migrations`
inside its own transaction and rolls back a failed file. Re-running does not
replay recorded files. No schema changes were needed for the submission
documentation/QA pass; add new, forward-only migrations rather than modifying
previously applied ones. CI applies a fresh schema and repeats migration;
the contract regression checks ledger, uniqueness and due-index metadata.
The runner uses filename tracking, **not checksum/drift validation**.

**Managed Azure stack:** keep the same Compose project/volumes, back up under
private permissions using `scripts/backup-eval.sh`, review migrations and
`config --quiet`, pull reviewed main, rebuild the API, wait for migrations
and healthy readiness, then run the remote smoke. See
[Azure](docs/azure-deployment.md) and [recovery](docs/recovery.md).
Migrations are applied before serving requests. For an outage/failed release,
review logs and retry after remediation; don't assume rolling back app code
also rolls back schema. Restore a tested backup if necessary after stopping
writers and reviewing data loss implications.

**Unmanaged legacy database only:** do not blindly mark migrations applied.
Back up and inspect its actual tables, columns, constraints, indexes and
data first. If and only if confirmed manually applied through 013 with no
ledger, run:
`npm run migrate -- --baseline-through=013_dispatch_outbox_database_polling.sql`.
This records filenames (does not verify schema) then applies 014 onward.
Never baseline a fresh, partially migrated or already managed database.
Migration 017 intentionally invalidates application sessions; 019 legacy
cross-profile assigned orders merit operator review; old order-line prices or
completed states are preserved. No destructive migration or reset is required
for the current managed deployment.

## Restaurant commerce

- Migration 020 adds constrained `menu_items.discount_percent` and `discount_ends_at` with an active-promotion partial index. Item base prices remain intact; new `order_items.base_unit_price_cents` snapshots are stored alongside the actual sold unit price. Old order lines have no discount history and are treated as undiscounted.
- A pure integer-minor-unit pricing function projects effective menu prices and calculates checkout. Price reads acquire ordered shared locks on matching menu rows; promotion edits acquire a row lock. The checkout calculates from locked rows, and idempotent retries return the stored order rather than repricing it.
- Restaurant analytics uses an authenticated restaurant ID and a single SQL statement with a bounded 7/30-day placement cohort, reusing the restaurant/date and order-line indexes. It returns aggregates only, not identities, raw orders or addresses. Today is partial; dates and hours use Asia/Kolkata. Evaluator orders are excluded. Sales are gross paid-and-delivered order amounts, not profits.
- Migration 021 adds a separate persistent menu_items.available flag (default true). Owner-scoped updates lock the menu row; checkout accepts only active and available rows under the existing ordered shared locks. Existing orders and idempotency retries are unaffected. Unavailable items remain visible to application customers with ordering disabled and are excluded from the evaluator's orderable menu and deal discovery. Promotions retain their expiry while temporarily unavailable.
- Customer deals expose only currently active promotions at approved application kitchens with a pickup point. No AI is needed for price calculation, disclosure or access control.

## Trade-offs and production boundaries

| Decision | Benefit | Limitation |
| --- | --- | --- |
| PostgreSQL outbox and unique constraints | Atomic READY and dispatch enqueue, recovery after restarts | Polling + transaction contention must be monitored |
| Redis GEO + 60s TTL | Fast geographic queries and cheap 5s pings | Location is approximate; silent riders go offline |
| Server-side 30s offer timeout | No stale acceptance; expired offers are reoffered | Client-visible acceptance latency includes rider response time |
| Optional route batching and surge-aware ranking | Uses spare capacity and recorded demand | Exact pairs, quadratic greedy larger batches; geographic heuristics are not full city route optimization |
| 250 m confirmation perimeter + customer consent | Prevents direct completion of app orders, keeps capacity reserved until confirmation | Browser GPS is client-reported; distance + uncertainty may require a better fix; no offline/assisted dispute flow |
| SSE | Simple authenticated server-to-customer events | Reconnect and bounded buffering required; background browsers may suspend |
| Password + admin passkey | Phishing-resistant privileged login | Partner/customer login is password-only by requested workflow; production MFA and email verification are deferred |
| Manual restaurant approval | No unauthorized restaurant session or directory listing | Business licence and rider DL/DigiLocker verification not implemented |
| Same-origin React app | No frontend secrets, no separate CORS deployment | Rebuild and restart API to serve new immutable assets |
| Server-owned expiring item promotions | Consistent checkout and durable sale snapshots | No stacking, margin/stock forecasts or coupons; user sees final price before mock payment |
| Bounded, on-demand SQL analytics | Fresh, tenant-scoped aggregate data without extra infrastructure | Not a warehouse; indexes and query budgets need monitoring as per-kitchen volume grows |
| Mock checkout and local grounded support | No payment or AI provider dependency in baseline evaluation | Commercial payment settlement remains deferred; external inference is optional and must be verified with operator credentials |

The 50,000-order/day assumption is an arrival-rate target, not a claim of
real-world fleet throughput. Benchmark results and synthetic lifecycle
limitations are explicitly recorded in [docs/benchmark.md](docs/benchmark.md).

## Application presentation and photo storage

- Migration 022 introduces `menu_item_photos(menu_item_id PK/FK, revision, webp, updated_at)`. A bounded WebP bytea stays separate from ordering rows; catalog queries project only revision/URLs, never binary data. Replacement updates the same row; deletion cascades with the menu item.
- Raw image upload is encapsulated in a Fastify plugin with a 2 MiB body limit, active application session and owner predicate before decoding, two concurrent sharp/libvips conversions per API process, capped pixel count/output, metadata stripping and rate limiting. Parameterized owner-scoped writes repeat the ownership check. Public reads require an approved restaurant and active menu item plus the current revision. API responses remain no-store, so removed images do not remain cacheable.
- PostgreSQL is a pragmatic durable store for this small evaluation deployment, with existing backup/restore coverage. At larger catalog scale, migrate image bytes to private object storage with CDN delivery, upload quotas and lifecycle policies; keep ownership and version metadata in PostgreSQL. This avoids mixing large binary data with the dispatch hot path.
- Customer receipts use a separate owner-scoped paid-order SQL read model with immutable sale line snapshots. The mandatory evaluator order/menu shapes and dispatch transaction semantics remain unchanged.
- The root redirects to the role app; `/live-demo` and its allowlisted assets require the current approved administrator refresh session (read-only lookup, no token rotation or session ID in the URL). Demo responses are not cached; evaluator APIs remain independent and public hooks are enabled only in evaluation mode. No database migration is needed for this route change.
- The React portal uses one mounted role workspace across task routes. Rider GPS lifetime is tied to the role session, not individual routes; customer cart remains in memory during navigation. Route refresh uses the existing same-origin SPA asset allowlist. Only static same-origin CSS and images are loaded.

## Grounded application assistants

```mermaid
flowchart LR
    Q[Question + bounded filters] --> A[Role + live session + strict schema + rate limit]
    A --> I[Intent policy]
    I -->|Dictionary task words only| G[Optional hosted model]
    G -->|Exactly one known tool, no arguments| V[Validate selection]
    I -->|Local fallback| V
    V --> T[Server-owned read-only tools]
    T -->|Authenticated subject or public catalog| DB[(PostgreSQL / Redis)]
    DB --> D[Deterministic answer + chart / items]
    D --> U[Signed-in role]
```

The model is outside the authorization boundary. SQL reads use bound parameters, restaurant identity comes only from the verified session, and customer order IDs are checked for ownership. The catalog read model exposes only public approved orderable items; the restaurant read model returns bounded aggregates and discount previews. No model-generated SQL, free-form output, tool arguments, mutations or cross-tenant reads. Role-scoped allowlists and strict input schemas are the controls; phrase-based injection refusals are a user-experience layer, not the security boundary. No new persistent AI conversation model or migration is needed. Request quotas are shared across roles via Redis; provider failure does not block dispatch or application commerce. Trade-offs: constrained intent vocabulary, one tool per request, no multi-turn memory, no external-model visibility into actual sales or menu data, no cost/margin model and no autonomous promotion publishing. Live inference requires an operator-configured account and key; CI uses mocked provider responses.

### Rider capacity and map boundaries
- Riders set a persistent per-shift carrying limit (1–10 for the application; evaluator actors remain 1–100). A capacity write locks the rider row, counts active orders and unexpired reservations, rejects unsafe reductions, and writes the new limit in the same transaction. No order lock is acquired by the capacity endpoint; dispatch keeps its order-before-rider lock ordering. Read-only capacity polling uses a single MVCC snapshot without taking a rider lock.
- Route planning checks all active and reserved commitments. Larger batches use bounded nearest eligible stop selection, preserving pickup-before-dropoff; the planner may reject feasible routes. No routing/AI provider requests inside dispatch.
- The application-owned tracking snapshot includes only the requesting customer's own pickup/dropoff and active assigned rider coordinates. Terminal or stale tracking removes the rider marker. Redis Pub/Sub/SSE is authoritative; visual transitions interpolate between confirmed samples without extrapolating.
- A dependency-free shared canvas renderer draws optional public OSM tiles and overlays riders, pickup and delivery locations. The default schematic has no third-party calls. Explicit activation sends visible tile coordinates and site-origin referrer to the tile host; CSP allows only its image origin, scripts and API requests remain same-origin. The street layer is nonessential and does not calculate ETA or road directions.
