# Tomato Live — architecture

See the [README](README.md) for run commands, API contract, benchmarks and deployment.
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

## Restaurant commerce

- Migration 020 adds constrained `menu_items.discount_percent` and `discount_ends_at` with an active-promotion partial index. Item base prices remain intact; new `order_items.base_unit_price_cents` snapshots are stored alongside the actual sold unit price. Old order lines have no discount history and are treated as undiscounted.
- A pure integer-minor-unit pricing function projects effective menu prices and calculates checkout. Price reads acquire ordered shared locks on matching menu rows; promotion edits acquire a row lock. The checkout calculates from locked rows, and idempotent retries return the stored order rather than repricing it.
- Restaurant analytics uses an authenticated restaurant ID and a single SQL statement with a bounded 7/30-day placement cohort, reusing the restaurant/date and order-line indexes. It returns aggregates only, not identities, raw orders or addresses. Today is partial; dates and hours use Asia/Kolkata. Evaluator orders are excluded. Sales are gross paid-and-delivered order amounts, not profits.
- Migration 021 adds a separate persistent menu_items.available flag (default true). Owner-scoped updates lock the menu row; checkout accepts only active and available rows under the existing ordered shared locks. Existing orders and idempotency retries are unaffected. Unavailable items remain visible to application customers with ordering disabled and are excluded from the evaluator's orderable menu and deal discovery. Promotions retain their expiry while temporarily unavailable.
- Customer deals expose only currently active promotions at approved application kitchens with a pickup point. No AI is needed for price calculation, disclosure or access control.

## Important trade-offs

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
- Route planning checks all active and reserved commitments. Larger batches use bounded nearest eligible stop selection, preserving pickup-before-dropoff. The planner may reject feasible routes; no external calls inside dispatch.
- The application-owned tracking snapshot includes only the requesting customer's own pickup/dropoff and active assigned rider coordinates. Terminal or stale tracking removes the rider marker. Redis Pub/Sub/SSE is authoritative; visual transitions interpolate between confirmed samples without extrapolating.
- A dependency-free shared canvas renderer draws optional public OSM tiles and overlays riders, pickup and delivery locations. The default schematic has no third-party calls. Explicit activation sends visible tile coordinates and site-origin referrer to the tile host; CSP allows only its image origin, scripts and API requests remain same-origin. The street layer is nonessential and does not calculate ETA or road directions.
