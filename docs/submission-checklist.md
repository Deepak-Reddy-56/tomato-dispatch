# Submission QA and evidence

**Review date: 27 December 2026 (IST).** Reviewed main after merged
[PR #22](https://github.com/Deepak-Reddy-56/tomato-dispatch/pull/22), commit
[`5313df4`](https://github.com/Deepak-Reddy-56/tomato-dispatch/commit/5313df42728e4809b60c49f559c73c5f8f7b405c).
The review distinguishes source/CI, observed deployment behavior, historic
benchmarks and remaining operator checks. It is not a security certification,
production SLA or competition score.

## Mandatory contract and scoring evidence

| Requirement | Verified evidence (merged PR #22) |
| --- | --- |
| M1 / 10: API and authentication | Public Swagger and OpenAPI JSON include the required routes. JWT role and ownership, schema validation, common error envelope; `authSecurity.test.ts`, `accountIdentity.test.ts`, `orderRoutes.test.ts`. Four role journeys in Compose CI. |
| M2 / 15: lifecycle and idempotency | `orders_customer_idempotency_key_unique`, request hash, row-locked transition table, server pricing, paid acceptance. `orderState.test.ts`, `orderRoutes.test.ts`, `orderService.test.ts`, payment test. |
| M3 / 10: location | Redis GEO, freshness TTL 60s, five-second producer, stale cleanup. `riderRoutes.test.ts` and actual offline expiry in recovery CI. No PostgreSQL location write; app session authorization may read SQL. |
| M4 / 20: concurrency | Order/rider row locks, pending capacity reservations, one pending/accepted offer index, 30s wall-time expiry/reoffer; `dispatchRace.test.ts`, `dispatchOutbox.test.ts`, `riderOffers.test.ts`. CI 300-order workload; prior 300/100 deployed workload completed in 109.25s; prior SQL audits zero violations. |
| M5 / 15: tracking | Required authenticated SSE route and snapshot, ETA refresh, stale/terminal states, user-owned positions; `orderTracking.test.ts` and real HTTPS smoke/browser CI. Public two-order demo observed authenticated SSE moving locations and ETAs. |
| M6 / 10: payments | Signed raw body, timestamp, event identity, amount, idempotent replay and conflict rejection; `paymentWebhook.test.ts` and real HTTPS smoke. Interprets replay rejection as rejecting stale/conflicting events and suppressing duplicate effect on identical signed delivery retries. |
| M7 / 10: AI | Exact `get_order_status`, `get_delay_reason` tools and scoped data, delay codes from stage evidence; `supportModel.test.ts`, `assistantModel.test.ts`, `dispatchRace.test.ts`. BOTH support tool selections observed in model mode on public demo during review. |
| Engineering / 10, G1, G2 | Integration race tests, simulator defaults 200/100, CI 300/100, paced benchmark, migration and restoration checks, deployment & architecture documentation. |
| Bonus / +30 possible | Both policy switches enabled on live dashboard; two orders assigned to one rider in live acceptance; `routeBatching.integration.test.ts` checks incompatible routes and capacity-five, `dispatchPolicy.test.ts` checks pressure and fairness, rate limit tests in account/location routes. |

See [exact API contract](api-contract.md) and [architecture](../ARCHITECTURE.md).
The submission-docs PR adds a regression test of exact OpenAPI routes/header/response
shape and the real PostgreSQL migration ledger and correctness-critical constraints,
as well as a second migration run in CI and expanded remote-smoke OpenAPI assertions.
No database migration or live schema mutation was required for these checks.

## CI results before submission-docs changes

Both main-branch workflows completed successfully for the reviewed commit:

- [Backend CI](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/runs/52101498790): checkout, tracked ignored-file check, npm ci, high/critical npm audit, typecheck, production build, migration, test suite, simulator 300 orders / 100 riders, paced benchmark smoke.
- [Azure Compose smoke](https://github.com/Deepak-Reddy-56/tomato-dispatch/actions/runs/52101498748): isolated HTTPS build, TLS/security headers + smoke, real browser demo and all four application-role journeys, concurrent bonus-policy HTTPS load + historical SQL audit, abrupt API/dependency outage recovery and backup restoration to a separate database.

During the current review, local typecheck/build and 53 non-datastore tests
passed (local test environment with loopback connection configuration;
no local PostgreSQL/Redis services available). Build retains the existing
TanStack module directive warnings, not a compilation failure. The newly added
datastore/OpenAPI contract test requires the migrated disposable CI database.
Recheck both workflows on the latest reviewed commit before merging/submitting.

## Historical live Azure acceptance (27 Dec 2026, before admin-only demo routing)

At the time, the control room was publicly served at the root URL. Opened the root,
[`/app/`](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/app/),
[`/docs`](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/docs) and
[`/ready`](https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com/ready)
in new browser tabs without entering credentials. Control room displayed both
bonus policies enabled and the three-zone scenario; readiness returned
`{"status":"ready"}`. Actual `/docs/json` contained all exact mandatory routes,
required header names and order, offer and evaluator-request fields.

Ran the public **2 orders / 1 rider** scenario with real API and simulated GPS
on the recorded HSR Layout roads:

| Live session result | Observed |
| --- | --- |
| Verified assignments | 2/2 |
| Confirmed paid/delivered orders | 2/2 |
| Peak assigned load; final active | 2/2; 0/2 |
| Mean client READY → accept | 734 ms |
| Observed SSE during movement | Rider coordinates changed; 4 and 6 minute ETAs in transit |
| Grounded order-status support | Model · get_order_status; delivered, no ETA |
| Grounded delay support | Model · get_delay_reason; delivered, no confirmed delay |
| API request failures before final support question | 0 observed (42 JSON requests at that sample) |

The result panel performs final authenticated order reads (paid, delivered and
unchanged assignment). This is a small **current live application acceptance
run**, not the SQL history audit or a new 300/50,000-order benchmark. The two
synthetic orders remain in the disposable database.

## Pre-submit checklist

| Item from brief | Status / action |
| --- | --- |
| Public repo | Verified via GitHub metadata: public, main branch. Earliest returned commit dates to 22 Dec 2026 (UTC); owner must compare actual repository creation timestamp to the official brief unlock time, which was not provided. |
| No secrets in repo/history | Targeted 55 available commit-diff and tracked-source scan found no matching real credential or sensitive file; ignored paths clean. Required mock webhook value is public by design. Review [security scope](security.md); run a dedicated full-clone history scanner before submitting, revoke any exposed credentials. |
| Public live link works incognito | Historical public entry points were verified from new normal browser tabs; a true private/incognito context was not independently verified. After final deployment, confirm root opens the app, /docs remains public, /live-demo redirects anonymous users to login, signed-in non-admins receive 403, and an administrator can open the demo. |
| README setup, .env.example, test logins, features, AI usage | Complete. Disposable role JWTs are self-service; app signup/provision instructions instead of shared credentials or admin secrets. If submission form explicitly requests test credentials, supply isolated non-admin credentials privately; admin passkey setup is operator-led. |
| ARCHITECTURE diagram/data model/trade-offs | Complete, with state, order lifecycle, concurrency and assistant diagrams plus migration/release safety. |
| Required names exact | Verified on deployed Swagger schema and source; new regression guard in submission PR. |
| Live evaluator secret / hook | Mock signing and actor creation worked in the live demo; Compose hardcodes the specified challenge-only value. |
| Final deployment | After any additional code/UI merges: pull reviewed main, back up as appropriate, rebuild and check /ready, run `npm run smoke:eval` from local machine; keep VM on and sufficient credits available. Do not run the heavy benchmark during the actual evaluation. |

### Final operator commands

Local PowerShell (not inside the Linux SSH terminal):

```powershell
cd D:\tomato-dispatch
git pull --ff-only origin main
$env:EVAL_BASE_URL = "https://tomato-dispatch.indiasouthcentral.cloudapp.azure.com"
$env:CONFIRM_EVAL_SMOKE = "true"
npm run smoke:eval
# Optional repeat evaluator load on disposable environment, away from the walkthrough:
npm run load:eval
```

On the VM, use the [deployment runbook](azure-deployment.md) and, if confirming
applied migrations, a read-only ledger inspection (no secret output):

```bash
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval \
  exec -T postgres psql -U tomato -d tomato -c 'SELECT name FROM schema_migrations ORDER BY name'
```

Do not reset/delete volumes, apply manual SQL changes or share private
configuration. Confirm the VM stays running before and during review.
