# Public evaluation deployment (Render, free tier)

Deploy the **isolated evaluation environment** using the repository's root
`render.yaml` Blueprint. The Blueprint declares one Docker web service, one
PostgreSQL 16 database and one Redis-compatible Key Value instance, all free
and in Singapore. PostgreSQL remains the source of truth for order lifecycle,
offers, rider capacity and the durable dispatch queue. Redis is used for
ephemeral rider location, online presence, rate limits and tracking events.

## Provision

1. Merge the reviewed deployment change to `main`.
2. In a Render Hobby workspace, select New > Blueprint and connect this public
   repository. Select `main` and the root `render.yaml`.
3. Review the plan before applying: the web service, PostgreSQL and Key Value
   must each show **Free / $0**. Do not select a paid replacement if a free
   database or Key Value slot is unavailable.
4. Apply the Blueprint and wait for the web service to become healthy. It uses
   the Docker image, migrates the database on startup (with an advisory lock),
   binds to Render's injected port, and checks `/ready`. Database and Key Value
   URLs are linked internally, with public datastore access disabled.
5. Copy the HTTPS web service origin provided by Render. Verify `/health`,
   `/ready`, and `/docs` before sharing the URL with the evaluator.

The Blueprint generates an independent JWT signing secret. Do not expose it
in the repository or client. The evaluation webhook secret
`whsec_aiopen_r2_test` is deliberately public per the challenge; it is **not**
a real payment provider credential. Public actor creation and mock payment
signing make this service unsuitable for real users or customer data.
Never point the evaluation service at a production datastore.

## Verify the deployed API

Run the smoke test from your local checkout (Node.js 24). It does not require
database access, private JWT signing credentials or a paid AI provider.

PowerShell:

```powershell
$env:EVAL_BASE_URL = "https://YOUR-SERVICE.onrender.com"
$env:CONFIRM_EVAL_SMOKE = "true"
npm run smoke:eval
```

Bash:

```bash
EVAL_BASE_URL=https://YOUR-SERVICE.onrender.com CONFIRM_EVAL_SMOKE=true npm run smoke:eval
```

The smoke test creates one synthetic order and checks the actual deployed
HTTP API: readiness, OpenAPI, actor roles, order idempotency, cross-customer
authorization, payment gating and signature verification, webhook replay,
async dispatch/offer acceptance, SSE updates including ETA and a second
location ping, grounded support and final delivery. It leaves a small
synthetic fixture in the isolated evaluation database; no remote deletion
or database access is required.

Without an external routing service, ETA is a labeled geographic approximation.
Without an AI provider key, the support endpoint invokes the same authorized
tools using a local intent selector. Configure optional services only if
available and authorized; no paid account is required for this baseline.

## Free-tier constraints

- Render's free web services can sleep after 15 minutes without inbound
  traffic; a cold start can take about a minute. The smoke test allows up to
  90 seconds for initial health. The service is not an always-on SLA.
- Free PostgreSQL expires after 30 days and has a limited storage allocation.
  Use the deployment for the evaluation window and monitor expiration.
- Free Key Value is in-memory only. A restart loses locations and presence;
  riders become available again after a fresh ping. Durable order and offer
  state stays in PostgreSQL while that database is available.
- A single small free container is intended for evaluation and demos, not
  a proven production-city deployment. Keep the 50,000-order benchmark on
  disposable local infrastructure. Measure smoke and evaluator-sized scenarios
  separately, recording actual host configuration and latency.

See Render's [free service limitations](https://render.com/docs/free) and
[Blueprint specification](https://render.com/docs/blueprint-spec).
