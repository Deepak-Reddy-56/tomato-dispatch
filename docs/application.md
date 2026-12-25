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
- `POST /api/auth/register` creates only customer accounts when explicitly
  enabled. An admin can provision restaurant and rider logins through
  `POST /api/accounts`. Admin creation is operator-only via CLI. There are no
  seeded passwords or self-service role selection.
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
- Logout deletes the refresh session and clears the cookie/client state. An
  already copied access token can remain valid until its short expiry. Refresh
  sessions expire after seven days; expired sessions for an actor are removed
  on that actor's next login. Additional expiry housekeeping, immediate
  access-token revocation, account disablement, email verification, password
  reset/change and MFA are future production requirements.
- The client serializes refresh operations within a tab and uses Web Locks
  when supported to coordinate cookie rotation across tabs.

## Start and provision

Local: set `APP_PUBLIC_ORIGIN=http://localhost:3000` in your private `.env`,
optionally set `ENABLE_CUSTOMER_SIGNUP=true`, run migrations, then
`npm run build` and `npm run dev`. Visit the exact configured origin.
The Vite build writes ignored files to `public/portal`. After frontend edits
rebuild and restart the API; generated bundles are loaded once at API startup.
Docker builds the frontend in its build stage; runtime installs no new packages.

On the Azure evaluation VM, Compose supplies `APP_PUBLIC_ORIGIN=https://$EVAL_DOMAIN`.
Customer signup defaults to false; set `ENABLE_CUSTOMER_SIGNUP=true` in the
private `.env.azure` only if you want disposable synthetic customer signup.
Do not store real customer/account credentials on the public evaluator VM.
The evaluation hook and app mock checkout are intentionally restricted to the
isolated evaluation profile, not production. Physically separate the standard
application and evaluator databases before real users are onboarded.

After reviewed changes are deployed and migration 016 has succeeded, provision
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
The CLI also supports customer, restaurant and rider, with rider capacity 1–2.

Sign in at `/app/` with your admin credentials. Provision restaurant and rider
accounts in **Onboard partner**, then use distinct browser contexts/profiles
for each account during a walkthrough. Share initial credentials privately.
No real payment provider is configured: standard-mode orders stay unpaid
until the existing signed webhook receives an authorized event.

## Application flows

| Role | Implemented |
| --- | --- |
| Customer | Discover registered kitchens, menu/cart with server pricing, idempotent placement, evaluation-only mock checkout, own order history, SSE tracking/ETA and grounded support |
| Restaurant | Own order list, legal accept/ready/cancel actions, add active menu items, pickup location |
| Rider | Explicit foreground GPS sharing at 5 s intervals, actual offers with expiry, accept/decline, backend route stops, assigned pickup/deliver actions |
| Admin | Actual application account/order aggregates, role-limited partner provisioning, recent application orders |

Application lists use authenticated role-scoped keyset queries and exclude
credential-free evaluator actors. The original dispatcher treats rider and order
actors according to its existing rules; the evaluator and real application
must not share a database outside a disposable demo. The admin summary is
application-wide counts, not measured fleet telemetry. The map displays textual
coordinates and route stops; no commercial map/route provider has been added.
Mobile GPS requires HTTPS, browser permission and foreground activity; background
browser suspension is why the existing offline TTL remains necessary.
The checkout uses the API's integer cents convention and labels amounts as
units because the contract does not specify a currency.

## API additions

All account responses use the existing error envelope and no-store headers.
Cookie-mutation endpoints require the same Origin.

| Endpoint | Access |
| --- | --- |
| GET /api/auth/config | Public: customer registration flag |
| POST /api/auth/register | Public, opt-in: email, password, display_name (customer only) |
| POST /api/auth/login | Public: email, password |
| POST /api/auth/refresh | Refresh cookie; rotates and returns renewed access token |
| POST /api/auth/logout | Refresh cookie; revoke and clear |
| GET /api/auth/me | Application JWT |
| POST /api/accounts | Application admin: display_name, email, password, role restaurant/rider, optional capacity |
| GET /api/portal/config | Public: isolated mock checkout flag |
| GET /api/portal/restaurants | Application customer; `limit`, `after` UUID |
| GET /api/portal/orders | Application role; `limit`, `after` UUID scoped to visible list |
| GET /api/portal/admin/summary | Application admin |
| POST /api/portal/menu | Application restaurant: name, price_cents |
| POST /api/portal/orders/:id/mock-payment | Evaluation profile + owning application customer only; invokes existing signed webhook server-side |

Other actions use existing API contracts and ownership. No frontend signing
secret is needed by the new app. For the mandatory external evaluation contract,
see the main README. New account unit/integration tests and a disposable
Compose Playwright test exercise signup, login, rotation, logout, role
restrictions, all four views, mock checkout and actual dispatch/delivery.

## Intentional scope

This is an evaluation-quality application foundation, not a claim of production
identity assurance. Before real deployment: email verification, password change
and recovery, MFA for privileged accounts, per-client trusted-proxy rate limiting,
account disabling, privacy/retention controls, commercial checkout, road maps,
and background-capable rider application. External AI activation remains deferred.
