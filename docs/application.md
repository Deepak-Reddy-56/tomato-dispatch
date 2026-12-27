# Tomato Live application

The original evaluation dashboard is at `/`. The React product workspace is at
`/app/`, with role-specific routes `/app/customer`, `/app/restaurant`,
`/app/rider` and `/app/admin`. It is served by the same Fastify deployment.
The role in a verified account determines the destination. A URL is not an
authorization boundary: API role and ownership checks remain authoritative.

## Identity and sessions

- The `actors` UUID and role remain authoritative for dispatch. New
  `account_credentials` rows connect a real sign-in to that actor; evaluation
  actors never gain credentials or application account access.
- `POST /api/auth/register` accepts customer (default), rider or restaurant
  registrations when explicitly enabled. Riders start with capacity two and customers
  and riders receive ordinary password sessions. Restaurants receive a pending
  approval record, **not** an access token or refresh cookie. Only an authenticated
  application admin can approve them. Approval uses an atomic conditional update
  and records the administrator and timestamp. Admin creation remains CLI-only.
  Existing restaurant accounts remain approved; no existing accounts are deleted.
  The admin-only `POST /api/accounts` API remains available for manual provisioning.
- Passwords use an asynchronous, salted, versioned scrypt hash (N=32768,
  r=8, p=3). Unknown email and wrong password produce the same login error;
  Redis rate limits also bound attempts. See the
  [OWASP password storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
- Login issues a five-minute Bearer JWT, stored only in React memory, and a
  seven-day absolute-lifetime opaque refresh cookie. The refresh secret is
  cryptographically random, stored as a SHA-256 digest, and consumed/rotated
  transactionally. The cookie is HttpOnly, SameSite=Strict, host-only; production
  also uses Secure and the `__Host-` prefix. No JWT in browser local/session
  storage. Login, refresh, registration and logout require the exact configured
  Origin. See [OWASP CSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html).
- Each application JWT carries a stable session UUID. An indexed PostgreSQL
  lookup checks that session on authenticated requests; the original evaluator
  tokens have no session ID and do not incur this lookup. Logout and refresh
  replay delete the whole session family, immediately rejecting subsequent
  access/refresh requests. A request already in flight may finish; SSE checks
  revocation on event refresh and at least every 15 seconds.
- Consumed refresh hashes are retained until the family is deleted/expired.
  Rotation locks the stable family row; concurrent reuse revokes the family.
  The client serializes refresh within a tab and uses Web Locks across tabs
  where available. Browsers without Web Locks may require re-login on a race.
  Expired families are removed at the actor's next login.
- Admin accounts must complete password + WebAuthn passkey
  with authenticator user verification. Password verification alone never
  issues an admin JWT or refresh cookie. [SimpleWebAuthn](https://simplewebauthn.dev/docs/packages/server)
  verifies the signature, configured origin/RP ID, challenge, and authenticator
  counter. Redis challenges expire in 180 seconds and are consumed atomically.
  One-time enrollment codes are random, hashed in PostgreSQL, valid for 30
  minutes and consumed transactionally only after successful registration.
  Operator recovery invalidates old credentials, pending challenges and sessions.
  No SMS/email OTP or password-only recovery bypass is offered.
- Registration requires explicit `age_confirmed: true`; the server records
  timestamp and policy version, not a birth date. This is self-attestation, not
  age verification. Redis limits registration to five requests per IP per ten
  minutes, three per normalized email per hour and 60 valid-body requests per
  minute globally; login and MFA have separate limits. The Azure API trusts
  exactly one private Caddy hop, which overwrites X-Forwarded-For.
- All credential and session database queries bind parameters. Existing access
  JWTs issued before migration 017 have at most five minutes remaining on core
  APIs; upgraded application-only endpoints require a session UUID immediately.
  Rotate JWT_SECRET in a planned maintenance window if immediate invalidation
  of all old tokens (including evaluator tokens) is required.

## Start and provision

Local: set `APP_PUBLIC_ORIGIN=http://localhost:3000` in your private `.env`,
optionally set `ENABLE_CUSTOMER_SIGNUP=true`, run migrations, then
`npm run build` and `npm run dev`. Visit the exact configured origin.
The Vite build writes ignored files to `public/portal`. After frontend edits
rebuild and restart the API; generated bundles are loaded once at API startup.
Docker builds the frontend in its build stage; runtime installs no new packages.

On the Azure evaluation VM, Compose supplies `APP_PUBLIC_ORIGIN=https://$EVAL_DOMAIN`.
Public signup defaults to false; set `ENABLE_CUSTOMER_SIGNUP=true` in the
private `.env.azure` to enable disposable customer, rider and restaurant signup.
The legacy environment variable name is retained for deployment compatibility.
Do not store real customer/account credentials on the public evaluator VM.
The evaluation hook and app mock checkout are intentionally restricted to the
isolated evaluation profile, not production. Physically separate the standard
application and evaluator databases before real users are onboarded.

After reviewed changes are deployed and migrations have succeeded, provision
the first admin from your private SSH terminal. This operator command reads
credentials via stdin; the password is not echoed or passed as a CLI argument:

```bash
cd ~/tomato-dispatch
python3 -c 'import getpass,json; print(json.dumps({"role":"admin","display_name":getpass.getpass("Admin display name: "),"email":getpass.getpass("Admin email: "),"password":getpass.getpass("Admin password (12+ characters): ")}))' \
  | sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval \
      exec -T api node dist/modules/accounts/provisionCli.js
```

Use a new strong password. The command outputs only the new account UUID,
role and email. It never updates or resets an existing account. For local
development the same JSON can be piped privately to
`node dist/modules/accounts/provisionCli.js` after build and migration.
The CLI also supports customer, restaurant and rider, with rider capacity 1–10.

### Enroll an existing or new administrator

Migration 017 deliberately signs out existing application sessions. It does not
delete accounts, orders, or riders. **Do not recreate an existing admin.**
After deploying, restart Caddy to load the updated trusted-forwarding config.
From the private SSH terminal, issue the initial enrollment code:

```bash
cd ~/tomato-dispatch
python3 -c 'import getpass,json; print(json.dumps({"email":getpass.getpass("Account email: "),"mode":"enroll"}))' \
  | sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval \
      exec -T api node dist/modules/accounts/enrollmentCli.js
```

The output contains a one-time secret; never paste it into GitHub, chat, logs
or a screenshot. Visit `/app/` on the exact configured HTTPS origin, enter
the existing admin credentials, enter the code, then create a passkey using
Windows Hello, a supported phone, or a compatible security key. Subsequent
sign-ins require password and passkey. If a device is lost, an authorized VM
operator must independently verify the account holder and use the same command
with `"mode":"recover"` instead; this is destructive to the account's old
passkey and sessions. An expired unused enrollment can be reissued using
`enroll`. Each admin account supports one registered credential. Migration 018 preserves existing admin passkeys and sessions; partner passkeys from migration 017 no longer participate in sign-in.

For a walkthrough, open separate incognito browser contexts or profiles for each role:
1. A customer chooses **Create an account → Order food**; a rider chooses **Deliver food**.
   Both enter disposable credentials, attest to being 18+, and start a password session.
2. A restaurant chooses **Restaurant**, enters its business name and disposable
   credentials, and submits its application. No restaurant session is issued yet.
3. The admin signs in with their password and passkey, opens **Applications**, reviews
   the restaurant name and email and selects **Approve**. The restaurant can now sign in.
4. The restaurant sets pickup coordinates and adds menu items. Approved restaurants
   appear in the customer directory even before setup, but checkout is disabled in the
   app until pickup coordinates exist and menu items are selected.

No shared or pre-seeded passwords exist. Existing admins do not need a new
enrollment. Keep signup disabled outside a disposable evaluation.
No real payment provider is configured: standard-mode orders stay unpaid
until the existing signed webhook receives an authorized event.

## Application flows

| Role | Implemented |
| --- | --- |
| Customer | Discover approved kitchens and current deals, menu/cart with server pricing, idempotent placement, evaluation-only mock checkout, own order history, SSE tracking/ETA, explicit receipt confirmation and grounded support |
| Restaurant | Self-register, await admin approval, own order list, legal accept/ready/cancel actions, add active menu items, expiring discounts, own sales analytics, pickup location |
| Rider | Self-register, explicit foreground GPS sharing at 5 s intervals, actual offers with expiry, accept/decline, backend route stops, assigned pickup and proximity-checked delivery requests |
| Admin | Actual application account/order aggregates, pending restaurant approval with audit fields, recent application orders |

Application lists use authenticated role-scoped keyset queries and exclude
credential-free evaluator actors. Dispatch separates application and credential-free evaluation riders for new offers and acceptance. The evaluator and real application must still not share a database outside a disposable demo. The admin summary is
application-wide counts, not measured fleet telemetry. Customer tracking and rider route views share optional attributed OpenStreetMap tiles and a geographic preview. The map does not calculate travel routes or claim commercial routing/traffic.
Mobile GPS requires HTTPS, browser permission and foreground activity; background
browser suspension is why the existing offline TTL remains necessary.
The application uses INR (₹) with Indian digit grouping and two decimal places. Existing API fields such as price_cents, total_cents and total retain their integer representation and names for compatibility: in the INR application these are paise. Quantities remain item counts, independent of monetary values.

## Sales analytics and promotions

1. Sign in as an approved restaurant, save a pickup point and add a menu item.
2. In **Menu promotions**, choose the item, set an integer discount (1–50%) and duration (1–168 hours). A discount must save at least one cent. Publish or replace an existing discount, or end it immediately.
3. Customers see deals only at approved restaurants with a pickup point. Discounts expire automatically on server time, without a scheduled cleanup job. Cart totals are estimates; the server computes the order total from locked menu rows, and shows the actual total before mock payment. Retrying an identical order with the same idempotency key retains its initial total even after expiration.
4. **Sales analytics** offers 7/30 calendar days including the current partial day in India time: placed/cancelled orders, paid-and-delivered sales, average completed order value, realized discounts, daily sales, ordering hours and top ten items by quantity. Orders are grouped by placement date, not payment or delivery time, so historical days can update when delivery completes. No evaluator fixtures or other restaurant data are included. Empty periods are genuinely zero; averages without completed orders are unavailable.

Money is in integer paise (UI shows ₹). Percentage savings are rounded down to a whole paise. No promotion stacking, margin predictions, inventory forecasting or automatic discount publishing is supported. Historical lines predating this migration retain their original sold price and have no known discount history. The commerce API is role-scoped, requires a revocable application session, uses parameterized SQL and rate limits analytics (20/min), promotion edits (30/min) and deals (60/min) by actor.

## Edit menu prices

In **Menu**, choose **Edit price** on a dish and save the new base price in rupees
(₹0.01–₹10,000, at most two decimals). The API accepts integer paise and requires
the owning restaurant's approved application session, with 30 edits/minute.
The new base price applies to future checkouts; a current percentage discount
and its original expiry remain unchanged. If the new price would make the
discount smaller than one paise, end or change the promotion first. Existing
orders, idempotent retries, payment totals and paid receipts retain their
original immutable unit price and base price. Checkout and price edits lock the
same menu row, so a concurrent checkout observes a consistent catalog price.
Customer menus and deals refresh through their existing catalog queries.

## Temporary menu availability

Approved restaurants can mark individual active items **Unavailable** (sold out or
not prepared) and mark them **Available** again at any time. The flag is
persistent, distinct from catalog activation, and defaults to available for all
existing/new items. Customers still see the item and base price but cannot add
it to a cart. Existing baskets show a removal action after their next catalog
refresh (15 seconds); if the catalog is stale, the backend rejects unavailable
items at checkout and the client refetches.

Unavailable items are omitted from the evaluator's orderable menu and customer
deals. Existing promotions are retained until their original expiry or explicit
removal; while an item is unavailable, customers cannot redeem the discount and
the restaurant cannot publish a new one. Re-enabling before expiry restores the
same promotion. A previously created order and its idempotent replay keep their
stored total; availability changes do not cancel existing orders or change sales
history. The toggle requires an approved restaurant's application session, is
scoped to its own active menu item and rate limited to 60 writes/minute per actor.

## API additions

All account responses use the existing error envelope and no-store headers.
Cookie-mutation endpoints require the same Origin.

| Endpoint | Access |
| --- | --- |
| GET /api/auth/config | Public: registration availability flag |
| POST /api/auth/register | Public, opt-in: email, password, display_name, age_confirmed=true, optional role customer (default)/restaurant/rider; restaurant gets approval_pending instead of session |
| POST /api/auth/login | Public: email, password; admin response contains MFA ticket only; pending restaurant receives 403 |
| POST /api/auth/mfa/enroll | Password-authenticated ticket + one-time enrollment code; returns creation options |
| POST /api/auth/mfa/verify | One-time ticket + WebAuthn response; returns session only on verification |
| POST /api/auth/refresh | Refresh cookie; rotates and returns renewed access token |
| POST /api/auth/logout | Refresh cookie; revoke and clear |
| POST /api/auth/logout-all | Application JWT + exact Origin; revoke every session for the actor |
| GET /api/auth/me | Application JWT |
| POST /api/accounts | Application admin: display_name, email, password, role restaurant/rider, optional capacity; returns account, no partner passkey |
| GET /api/accounts/pending | Application admin; optional after UUID, lists only pending restaurant applications |
| POST /api/accounts/:id/approve | Application admin + exact Origin; atomic pending-to-approved change |
| GET /api/portal/config | Public: isolated mock checkout flag |
| GET /api/portal/restaurants | Application customer; `limit`, `after` UUID |
| GET /api/portal/orders | Application role; `limit`, `after` UUID scoped to visible list |
| GET /api/portal/admin/summary | Application admin |
| POST /api/portal/menu | Application restaurant: name, price_cents |
| GET /api/portal/restaurant/analytics | Application restaurant only; own aggregates, optional days=7 or 30 |
| PUT /api/portal/menu/:id/price | Application restaurant, own active item; integer base price_cents 1–1000000 |
| PUT /api/portal/menu/:id/availability | Application restaurant, own active item; boolean available |
| PUT /api/portal/menu/:id/promotion | Application restaurant, own active item; discount_percent=1–50, duration_hours=1–168 |
| DELETE /api/portal/menu/:id/promotion | Application restaurant, own active item; remove the discount |
| POST /api/portal/customer/assistant | Customer application session; question, optional order_id, budget_cents, dish; read-only |
| POST /api/portal/restaurant/assistant | Restaurant application session; question, optional days, discount_percent; own aggregate read-only insights |
| GET /api/portal/deals | Application customer; optional limit=1–50 (default 12) |
| GET /api/restaurants/:id/menu | Existing endpoint; application sessions receive effective price, base price and promotion metadata; evaluator menu shape unchanged |
| POST /api/orders/:id/delivery-request | Assigned application rider: proximity-checked active handoff request, returns request_id and expires_at |
| POST /api/orders/:id/delivery-confirmation | Owning application customer: request_id, confirms receipt if the request and proximity remain valid |
| POST /api/portal/orders/:id/mock-payment | Evaluation profile + owning application customer only; invokes existing signed webhook server-side |

Other actions use existing API contracts and ownership. No frontend signing
secret is needed by the new app. For the mandatory external evaluation contract,
see [API contract](api-contract.md). New account unit/integration tests and a disposable
Compose Playwright test exercise signup, login, rotation, logout, role
restrictions, approval race, password reveal, all four views, mock checkout and actual dispatch/delivery.

## Customer-confirmed delivery

Application orders keep the existing state machine: a handoff is not a new
order status. Once the rider has picked up a paid order, the rider requests
delivery confirmation from the dashboard. The server validates the assigned
rider and the stored delivery point, requires a GPS fix less than 20 seconds
old, and requires device-reported accuracy of at most 100 metres.
The straight-line distance **plus reported uncertainty** must be at most
250 metres. Poor accuracy cannot enlarge the geofence.

The request is stored in PostgreSQL for three minutes. The order stays
PICKED_UP and counts against the rider's capacity. The owning customer sees
an explicit **Confirm receipt** button on the order list and live tracking
view. Confirm only after receiving the food. The server revalidates request ID,
expiry, assigned rider and fresh proximity, then atomically records confirmation
and transitions the order to DELIVERED. Duplicate clicks are idempotent; a
renewed request cannot be confirmed with an older ID. The normal status API
cannot bypass this for application orders, even from an admin session.
The credential-free evaluator retains the original PICKED_UP → DELIVERED
contract. Migration 019 marks existing application orders without rewriting
their status or requiring confirmation of already completed orders. New dispatch offers and accepts match the order policy to the rider account type; pre-existing cross-profile assigned orders need operator review before migration because they are not reassigned automatically.

Application GPS pings optionally include `accuracy_m` and `fix_age_ms`.
The server uses a short-lived Redis key for handoff evidence, separate from
the normal 60-second online TTL. Missing, inaccurate or stale proof fails
closed. The customer UI uses human-readable ETA text instead of internal
reason codes or coordinate strings. The authenticated tracking API supplies
actual rider position for the live map; proof metadata is never returned
to the customer. Requests expire if the customer does not respond; the rider
can retry inside the perimeter. Dispute/assisted handoff and authenticated
native-device location attestation are not implemented. Browser GPS is
client-reported and can be spoofed, so this is an operational proximity check
plus customer consent, not cryptographic proof of physical delivery.

## Intentional scope

This is an evaluation-quality application foundation, not a claim of production
identity assurance. Before real deployment: email verification, password change
and recovery, customer/partner MFA, multi-passkey self-service recovery, account disabling,
security-event audit/alerting, automatic session expiry housekeeping, privacy/retention controls, commercial checkout, contracted routing/tile infrastructure,
and background-capable rider application. External AI is optional and operator-configured.

A stolen live bearer token can still be used until expiry or revocation; TLS, HttpOnly cookies, in-memory JWTs and replay detection reduce risk, not eliminate it. Email ownership and actual age are not verified; duplicate registration can disclose account existence. No password change or email reset provider is configured.

Rider driving licence and DigiLocker identity verification are deliberately deferred.
No DL numbers, identity-document files or DigiLocker tokens are collected or stored.
Restaurant approval is manual evaluation onboarding, not business-license verification.

## Task-focused portal and menu photographs

The role workspace at `/app/{role}` remains the default sign-in destination. The dock links to separate pages, with browser back/forward and reload supported. Customer pages: Explore, Deals, Menu (restaurant query parameter), Cart, Your orders, Support and paid Receipt. Restaurant pages: kitchen orders, menu, promotions, sales analytics and pickup location; rider pages: current shift, offers, planned route and deliveries; admin pages: overview, applications and orders. The evaluation-enabled overview also links to the admin-only `/live-demo` control room. The deployment root redirects to `/app/`; no app account is needed for the dedicated evaluator actor API. GPS sharing stays active when the rider navigates inside their workspace. A page reload intentionally resets in-memory cart/GPS state; no access tokens or cart contents are written to browser storage.

Restaurants can upload, replace or remove their own dish photos in Menu. JPEG/PNG/WebP uploads up to 2 MiB and 12 megapixels are decoded server-side and re-encoded as WebP, longest edge ≤1024 px and maximum stored size 300 KiB. EXIF is stripped, orientation normalized and animation/SVG rejected. Conversion is limited to two concurrent operations per API process, with per-restaurant rate limiting. Only approved, active catalog items have public versioned photo URLs. Missing photos display an honest placeholder. No third-party image upload service or filesystem storage. The photo lives in PostgreSQL and is included in existing backups; no new Azure service or credential is needed.

The receipt page is available for a customer's own paid orders only. It uses immutable line item snapshots and the stored order total, including known discount savings; no invented tax, fee or receipt data. The browser Print / save PDF action prints just the receipt. Older orders without promotion snapshots omit unknown savings. The receipt is a payment record for the mock evaluation checkout, not a tax invoice.

## Grounded application assistants

Customers open the floating Ask Tomato button to ask about deals, dish names and item budgets, or select their own order from Your orders or Support for live status and delay support. The answer returns a small current catalog result set, not invented recommendations or a full shopping cart. Restaurants open the same lightweight chat button for actual charts, top items by units or revenue, ordering hours and discount price scenarios. The existing Sales analytics page remains available. The chat is minimized by default, closes on task navigation, and retains its latest response only in the current signed-in workspace. All sale figures exclude unpaid, undelivered and evaluator orders. The exact period includes the partial current day (IST). Proposed discounts must be reviewed and published manually in Promotions.

Only the authenticated application role can use its own assistant. Strict request schemas reject extra fields, including attempted tenant overrides. The optional model sees an allowlisted task-word projection (not the original free-form question or any retrieved records), chooses an enumerated tool without parameters, and never authors factual business responses. All values and scopes are server-selected, validated and read via parameterized queries. Obvious malicious requests receive a refusal; unknown provider tools, nonempty arguments, invalid responses and quota/deadline failures fall back to local mode. No stored conversation history or autonomous writes. Users should not enter sensitive information. Provider credentials are private, never included in the client bundle. See [model configuration](ai-provider.md) for activation and limits. Unit tests exercise malicious provider replies; integration tests exercise tenant separation, invalid fields, order ownership, availability, price and discount evidence; the browser smoke checks both role views. Live inference must be verified separately with the configured provider.

### Rider shift and live map
On **Shift**, set your carrying limit from 1 to 10 orders. It persists until changed; no midnight reset can silently strand an active delivery. A reduction below the number of assigned orders plus pending offers is rejected. Only your authenticated rider account can read or change this limit. The app displays accepted and reserved loads separately.
On **Orders → tracking** customers see an original helmeted 3D-style scooter courier with a delivery backpack tied to actual SSE rider locations, restaurant pickup (before pickup), their own dropoff, and ETA. A stale or completed stream never presents a fresh rider location. The rider **Route** view shows planned stops. Both views have an optional **Show street map** button that loads attributed OpenStreetMap tiles, with the geographic preview still available if tiles fail. No Google key or additional dependency is required. The map does not calculate navigation or claim live traffic.
