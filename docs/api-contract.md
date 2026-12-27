# API contract

Base URL: [public evaluation](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com) or `http://localhost:3000`. Live [Swagger UI](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/docs) and machine-readable `/docs/json` are generated from the actual registered Fastify schemas. The following paths are literal; OpenAPI uses brace placeholders for path parameters.

HS256 JWT in `Authorization: Bearer TOKEN` for protected endpoints; production tokens must include a valid expiry. Roles: customer, restaurant, rider, admin. Actor tokens used for testing are issued by the evaluation hook. Application accounts use password sign-in, mandatory admin passkeys, age-attested opt-in registration for customers, riders and restaurants, manual restaurant approval, and revocable rotating refresh sessions described in [the application guide](application.md); the evaluator token contract is unchanged. Errors use `{"error":{"code":"...","message":"...","details":[]}}` (details optional).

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

## Order lifecycle

Create with a unique `Idempotency-Key` scoped to the customer:

```json
{
  "restaurant_id": "550e8400-e29b-41d4-a716-446655440000",
  "delivery_location": {"latitude": 12.98, "longitude": 77.60},
  "items": [{"menu_item_id":"550e8400-e29b-41d4-a716-446655440001","quantity":2}]
}
```

Discover real menu item IDs via the menu endpoint. Price is calculated server-side, and response includes `id`, `status`, `total` (integer minor units; paise in the INR app). Identical retries return the same order; conflicting payload with same key returns 409.

`PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`. Only paid orders can be accepted. Restaurant advances to ACCEPTED/READY; assigned rider advances pickup/delivery for evaluator orders. Application orders use the separate customer-confirmed handoff; even admin cannot bypass it. Customers may cancel while PLACED; restaurant/admin may cancel before pickup. Admin may advance legal transitions but cannot bypass payment or assigned-rider requirements. Status requests use `{"status":"READY"}`.

Payment: sign the exact raw JSON `{"id":"unique-event-id","type":"payment.succeeded","data":{"order_id":"ORDER_UUID","amount":500}}` with HMAC-SHA256 over `<unix seconds>.<raw body>`. Header: `X-Signature: t=SECONDS,v1=HEX`. Invalid/expired signatures and conflicting event replays are rejected; an identical signed retry is acknowledged without applying payment twice. Amount must equal total. The timestamp tolerance is ±300 seconds. A valid identical retry returns HTTP 200 with `{"received":true,"duplicate":true}` and has no second effect; a first valid event returns `duplicate:false`. A forged/stale signature returns 401; reused event ID with different signed raw bytes or mismatched amount returns 409.

## Evaluation hook and rider offers

Enable `ENABLE_EVAL_HOOKS=true` only on a disposable evaluation environment. In production also specify `DEPLOYMENT_PROFILE=evaluation`, an independent random JWT secret (32+ characters), and `WEBHOOK_SECRET=whsec_aiopen_r2_test`. In standard production the hook cannot be enabled, and the public webhook secret is rejected at startup. Evaluation endpoints are rate-limited and **must not share a production database**. See [security boundaries](security.md).

```json
{"riders":100,"restaurants":10,"customers":20,"near":{"lat":12.97,"lng":77.59},"rider_capacity":2}
```

Returns `riders:[{id,token,capacity}], restaurants:[{id,token}], customers:[{id,token}]`. Actors have one-hour tokens; one valid menu item per restaurant and pickup/rider coordinates are seeded. Counts support 0–1,000 each; rider_capacity supports 1–100. The app rider capacity endpoint supports 1–10 and requires a credential-backed session.

Send rider locations every five seconds with `{"lat":12.97,"lng":77.59}` (also accepts latitude/longitude). GET offers returns `{"offers":[{"offer_id":"UUID","order_id":"UUID",...}]}`. Accept using that `offer_id`; no request body is required. A successful accept returns `{ "order_id": "...", "assigned_rider_id": "..." }`. A ping returns HTTP 204. Retry successful accepts safely; a late or unavailable offer returns 409.

## Live tracking

```sh
curl -N -H "Authorization: Bearer CUSTOMER_TOKEN" http://localhost:3000/api/orders/ORDER_UUID/track
```

The stream uses `Content-Type: text/event-stream`, with bearer authentication. It emits `event: tracking` with a JSON snapshot containing order status, assigned rider ID, latest coordinates, ETA, ETA status/breakdown, and observation timestamp. It closes on terminal order states or when the token expires (checked before emitting each snapshot and on refresh). Reconnect for a current snapshot. The legacy `/api/orders/:id/tracking/events` path is retained. A status/position is refreshed on an invalidation and at least every 15 seconds. An SSE stream terminates for terminal orders, expired/revoked sessions or unavailable downstream state; reconnect to get a fresh snapshot. Browser consumers should use a streaming fetch with a Bearer header (native EventSource does not support custom headers).

## Grounded support

`POST /api/support/ask` body:

```json
{"order_id":"ORDER_UUID","question":"Why is my order late?"}
```

The support service authorizes order ownership before choosing a read-only tool (`get_order_status` or `get_delay_reason`). The server executes the tool and formats the answer from real tracking state, ETA and delay classification. Delay reasons reflect observed stages and operational thresholds, not speculative causes or promised delivery times. The existing evaluator endpoint and tool names are unchanged. Response includes `answer`, `order_id`, `status`, `eta_minutes`, `eta_status`, `delay_reason`, `delay`, `rider_location`, `observed_at`, `tool` and `mode`. The delay object carries code, detail, stage age, threshold and is_delayed. Codes: PAYMENT_PENDING, AWAITING_RESTAURANT, RESTAURANT_PREPARING, WAITING_FOR_RIDER, RIDER_LOCATION_STALE, AWAITING_PICKUP, IN_TRANSIT, AWAITING_CUSTOMER_CONFIRMATION, COMPLETED, CANCELLED.

## Customer and restaurant assistants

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

See [model configuration](ai-provider.md) for opt-in deployment and limits.
