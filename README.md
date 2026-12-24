# Tomato Dispatch Backend

Backend API for food ordering and delivery dispatch.

## Local development

Requirements: Node.js, npm, and Docker Desktop.

1. Configure `.env` with `DATABASE_URL` and a private, random `JWT_SECRET` of at least 32 characters. `REDIS_URL` defaults to `redis://127.0.0.1:6379`. Production startup fails if `JWT_SECRET` is missing or evaluation hooks are enabled. Keep `.env` uncommitted.
2. Start local PostgreSQL and Redis:

   ```powershell
   docker compose up -d postgres redis
   ```

3. Apply the SQL files in `database/migrations` once each, in numeric order. For example:

   ```powershell
   Get-Content -Raw .\database\migrations\001_create_actors.sql |
     docker exec -i tomato-dispatch-postgres-1 sh -c 'psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
   ```

   Repeat with each migration file through `013_dispatch_outbox_database_polling.sql`.

4. Run the server and tests:

   ```powershell
   npm run dev
   npm test
   ```

OpenAPI documentation is available at `/docs`.

## Local order API load test

Run `npm run loadtest` with local PostgreSQL and Redis running. The script refuses a non-loopback `DATABASE_URL`, seeds temporary actors and a menu item, submits 5,000 order requests at concurrency 20 by default, reports throughput and latency percentiles, then removes its test data. Override the bounded workload with `LOAD_TEST_REQUESTS` (maximum 100,000) and `LOAD_TEST_CONCURRENCY` (maximum 200). This measures order creation only; its throughput is compared with the 50,000/day average, not a defined peak-load SLA.

## Create an order

`POST /api/orders` requires a customer JWT and an `Idempotency-Key` header. The server validates menu item IDs, retrieves prices from PostgreSQL, and creates the order and item snapshots in one transaction. It does not accept a client-supplied price.

Example request body:

```json
{
  "restaurant_id": "550e8400-e29b-41d4-a716-446655440000",
  "delivery_location": {
    "latitude": 40.7128,
    "longitude": -74.006
  },
  "items": [
    {
      "menu_item_id": "550e8400-e29b-41d4-a716-446655440001",
      "quantity": 2
    }
  ]
}
```

The response includes `id`, `status`, and `total`. `total` is an integer amount in cents. Repeating the same request with the same customer and idempotency key returns the existing order; reusing that key for a different request returns `409 Conflict`.

Requests may contain up to 100 lines, with a quantity from 1 to 1000 per line.
`delivery_location` is required and contains the customer's delivery coordinates. The API rejects missing or out-of-range coordinates. Older orders created before this requirement may not have coordinates, so their ETA can remain unavailable.

`GET /api/orders/:id` returns the order and saved item/price snapshots to its customer, restaurant, assigned rider, or an admin. `POST /api/orders/:id/status` accepts a JSON body such as `{"status":"ACCEPTED"}`. Restaurants advance orders through `ACCEPTED` and `READY`; the assigned rider advances them through `PICKED_UP` and `DELIVERED`. Customers may cancel while `PLACED`; the order's restaurant or an admin may cancel before pickup. The API rejects illegal transitions and refuses `ACCEPTED` until payment is marked `SUCCEEDED`.

## Current implementation scope

Order creation and the signed payment-success webhook are implemented. Riders can update their own location with `POST /api/riders/:id/location` using a rider JWT and a `{ "latitude": ..., "longitude": ... }` body. Online freshness expires after 60 seconds; coordinates are stored in Redis GEO and are not persisted as transactional order data.

When a restaurant moves an order to `READY`, the same PostgreSQL transaction records a dispatch outbox row. PostgreSQL is the durable dispatch queue: the worker polls due rows and creates rider offers directly, using row locks and a one-pending-offer constraint to make repeated polling safe. Orders without eligible riders or pickup coordinates are retried after a delay. The unused Redis Stream relay was removed so there is no unconsumed second queue.

Restaurants must set their pickup point with `PUT /api/restaurants/:id/location`. Dispatch offers go to one eligible online rider at a time, nearest-first, starting within 2 km and widening up to 20 km after no response or no available rider. Each offer expires after 30 seconds. Riders can view offers with `GET /api/riders/:id/offers`, accept with `POST /api/riders/:id/offers/:offerId/accept`, or decline with the corresponding `/decline` route. Acceptance is transactional and rechecks rider capacity.

The test actor hook `POST /api/eval/actors` is disabled by default. Set `ENABLE_EVAL_HOOKS=true` only in a non-production environment to enable it. It creates rider, restaurant, and customer actors, returns role JWTs, and seeds riders at the requested `near` coordinates. Production startup rejects this setting.

Live order tracking and a route-based approximate ETA are implemented.

Customers can retrieve a tracking snapshot with `GET /api/orders/:id/tracking` or subscribe to server-sent events at `GET /api/orders/:id/tracking/events`. The stream sends a complete tracking snapshot when the order status, rider assignment, or rider location changes. Configure `ROUTING_BASE_URL` with a private OSRM-compatible routing service to estimate route duration: while `READY`, ETA includes rider-to-restaurant and restaurant-to-customer legs; while `PICKED_UP`, it uses rider-to-customer. The response includes `eta_status` and an `eta_breakdown`; `eta_minutes` is `null` with an explicit status when coordinates, a fresh rider location, or a route are unavailable. No public routing provider is configured by default, so precise rider and customer locations are not sent to a third party. This is a route-duration baseline, not the traffic-, preparation-, and supply-aware predictive model used by large delivery platforms.

The payment webhook expects a timestamped `X-Signature` and signs the exact raw request body. Its `amount` is in cents, must equal the order total, and event IDs are persisted for idempotent retries.
