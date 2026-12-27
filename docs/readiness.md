# Evaluation readiness: performance, UX and data safeguards

This review applies the three user-provided December 2026 references as
practical checklists, not as mandatory features or a certification:

- [Production-readiness checklist](https://www.instagram.com/reel/DhVvJr-RRra/)
- [Visual polish checklist](https://www.instagram.com/reel/DhVjfqToN_j/)
- [Legal/privacy and accessibility checklist](https://www.instagram.com/reel/DhXaMcWICbv/)

## Applied to Tomato Live

| Area | Implementation / evidence |
| --- | --- |
| Redis and query cost | Redis GEO, TTL, cached routing estimates when configured, Pub/Sub and bounded surge sampling are already implemented. SQL correctness, queue locking and durable assignment remain unchanged. |
| Response size | Compact same-origin HTML/CSS/ES modules, optimized local PNG icon/preview, no external image-heavy gallery, and Caddy gzip/zstd for static dashboard responses only. SSE and authenticated API responses bypass compression. |
| User experience | Aligned panel grid, design tokens, readable text, one-line action labels, stable loading skeletons, meaningful empty/error states, real order status and explicit progress. No optimistic delivery/payment claims. |
| Accessibility | Semantic headings/landmarks and lists, skip link, visible focus, labeled native controls, status/error feedback, reduced-motion support and textual route/coordinate summary alongside the canvas. Desktop/mobile Playwright checks; not a certified WCAG audit. |
| Data hygiene | Synthetic actors only; short-lived Bearer tokens in runtime memory; no analytics, tracking cookies or third-party embeds. Attributed street tiles are an explicit external asset request when the demo starts. No real payments, subscriptions, refunds or fake reviews. A factual usage/data notice and repository contact link are visible. |
| Security | Existing JWT expiry and HS256 restriction, RBAC, parameterized SQL, HMAC/replay handling, idempotency keys, scoped rate limits, CSP, no-store and HTTPS headers. Only evaluation assets/hooks are public; real provider/private keys remain server-side. |
| Reliability | Client JSON request deadline, bounded SSE parsing/reconnect backoff, clear unavailable states, no unbounded browser activity/history arrays. Existing PostgreSQL/Redis outage recovery and durable outbox tests remain. |
| Observability | Existing structured logs, readiness probes, historical benchmark P95s, and session-local HTTP counts/failures/P95, last confirmed ping and backend order events. Browser latency is not server-side fleet telemetry. |
| Backups | Private opt-in PostgreSQL backup script, restore into a separate disposable CI database, and optional nightly schedule instructions. No automatic deployment changes, offsite encryption or full disaster recovery guarantee. |
| Engineering | Separate browser transport and schematic renderer, pinned Playwright dev dependency, SSE decoder/signature tests and real browser smoke in isolated Compose CI. Production installation remains dependency-light. |

## Scope distinctions and deliberately deferred work

- No search box, user gallery or large result browsing exists in the demo:
  debounce, image lazy loading, WebP migration and API pagination should be
  introduced only when those features need them. The preview/icon are small.
- The public synthetic console needs no password login or session cookies. The separate role application uses salted scrypt, rotating HttpOnly refresh cookies and mandatory admin passkeys; see [identity and sessions](application.md#identity-and-sessions).
- No true purchase, subscription or review system exists. The separate application supports opt-in signup, real catalog entries and restaurant-uploaded WebP images but only mock checkout. Do not add fictional
  business details, refund policies or irrelevant consent banners merely to
  check a box. The evaluation data notice is not a production privacy policy
  or legal compliance representation.
- Attributed OpenStreetMap street tiles load when a synthetic demo session starts; signed-in tracking remains opt-in; no traffic data, external analytics, proprietary images, or copied UI. Locally bundled, attributed OSRM road geometry drives synthetic pings and animation even if tiles fail. Actual signed-in GPS remains untouched. See [road fixtures](demo-road-fixtures.md). Open Graph metadata targets the current public
  hostname; update it if the deployment hostname changes.
- The single-VM evaluation is not a horizontally scaled production platform.
  Async queue, PostgreSQL row locks and shared Redis invalidation design permit multiple API processes; additional load balancing, scale-out capacity testing, OpenTelemetry
  collection, automated deployment rollbacks, provider circuit breakers,
  encrypted offsite backups and production monitoring require explicit
  infrastructure and policy decisions. Existing routing/model timeouts
  and fallback are preserved. AI provider configuration and verification remain operator-managed.
- No automatic production or legal assurance is implied. Real launch would
  require a genuine identity/payments setup, applicable-law review, data
  retention/deletion and privacy policies, verified accessibility, threat
  modeling and recovery/monitoring appropriate to its actual users and region.

- Walkthrough defaults to three separated delivery zones with a city overview, per-rider focus and grouped order rows; the result panel verifies assignments and final paid/delivered states through authenticated HTTP reads, not a historical SQL audit.
