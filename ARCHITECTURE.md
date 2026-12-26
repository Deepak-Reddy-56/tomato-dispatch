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
    F --> S[Grounded support tools]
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

- `orders`: authoritative status, payment state, total in integer cents,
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

## Important trade-offs

| Decision | Benefit | Limitation |
| --- | --- | --- |
| PostgreSQL outbox and unique constraints | Atomic READY and dispatch enqueue, recovery after restarts | Polling + transaction contention must be monitored |
| Redis GEO + 60s TTL | Fast geographic queries and cheap 5s pings | Location is approximate; silent riders go offline |
| Server-side 30s offer timeout | No stale acceptance; expired offers are reoffered | Client-visible acceptance latency includes rider response time |
| Optional route batching and surge-aware ranking | Uses spare capacity and recorded demand | Geographic heuristics are not full city route optimization |
| 250 m confirmation perimeter + customer consent | Prevents direct completion of app orders, keeps capacity reserved until confirmation | Browser GPS is client-reported; distance + uncertainty may require a better fix; no offline/assisted dispute flow |
| SSE | Simple authenticated server-to-customer events | Reconnect and bounded buffering required; background browsers may suspend |
| Password + admin passkey | Phishing-resistant privileged login | Partner/customer login is password-only by requested workflow; production MFA and email verification are deferred |
| Manual restaurant approval | No unauthorized restaurant session or directory listing | Business licence and rider DL/DigiLocker verification not implemented |
| Same-origin React app | No frontend secrets, no separate CORS deployment | Rebuild and restart API to serve new immutable assets |
| Mock checkout and local grounded support | No payment or AI provider dependency in baseline evaluation | Commercial payment provider, broader restaurant/customer AI analytics and external model deployment remain future work until implemented and tested |

The 50,000-order/day assumption is an arrival-rate target, not a claim of
real-world fleet throughput. Benchmark results and synthetic lifecycle
limitations are explicitly recorded in [docs/benchmark.md](docs/benchmark.md).
