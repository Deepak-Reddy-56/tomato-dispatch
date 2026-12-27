# Deploy to an Azure Linux VM (evaluation only)

This Compose stack is for the challenge, not real customers or payments. It
runs PostgreSQL, Redis, the API/worker and Caddy on one continuously running
VM. PostgreSQL and Redis are never published on host ports. The evaluator's
mock webhook secret and actor hook are intentionally public, but the JWT
signing key and database password are independently generated and private.

## 1. VM and DNS

Use an Ubuntu 24.04 x64 VM, preferably at least 2 vCPUs and 4 GiB RAM. With
Azure for Students, compute, disk, public IPv4 and outbound traffic consume
credits when not covered by the subscription's free allowances. Keep the
spending limit enabled, check actual prices and credit usage, and do not
upgrade to a paid subscription. A VM can still fail or be stopped when
credits expire; this is not a production availability guarantee.

In Azure, set a DNS name label on the VM's public IP and copy the full DNS name
actually shown in the portal. It will be similar to
`your-label.region.cloudapp.azure.com`; do not infer the hostname from a
region or IP. Allow inbound TCP 80 and 443 for public HTTP and HTTPS. Restrict
SSH (22) to your own public IP. Leave inbound 3000, 5432, and 6379 closed.
Do not expose the database or add a second public API port.

Install Docker Engine, the Compose plugin, and Git using the
[official Ubuntu Docker installation guide](https://docs.docker.com/engine/install/ubuntu/).
Use `sudo docker` rather than adding broad Docker socket access if the VM
has only one administrator.

## 2. Start the stack

On the VM, clone the repository at the reviewed commit/branch:

```bash
git clone https://github.com/Deepak-Reddy-56/tomato-dispatch.git
cd tomato-dispatch
```

Create the private environment file once. Use the real DNS hostname (no
`https://` or trailing slash), and keep the same password across restarts
because PostgreSQL's initialized volume retains it. The hex password is
safe to interpolate into a PostgreSQL connection URL.

```bash
if [ ! -e .env.azure ]; then
  read -r -p "Azure DNS hostname: " domain
  (umask 077
   printf 'EVAL_DOMAIN=%s\nPOSTGRES_PASSWORD=%s\nJWT_SECRET=%s\n' \
     "$domain" "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > .env.azure)
fi
chmod 600 .env.azure
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval config --quiet
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval up -d --build --wait
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval ps
```

Do not print or commit `.env.azure`. It is excluded by the repository's
`.gitignore` and `.dockerignore`. The API waits for healthy dependencies,
runs migrations under the migration advisory lock, and starts the queue
worker. Caddy serves the actual HTTPS hostname using publicly trusted
automatic certificates once DNS reaches the VM and public TCP 80/443
are available. The reverse proxy supports streamed SSE without buffering
text/event-stream responses. Caddy stores certificates in its named volume.

## 3. Verify public HTTPS

From your laptop, open `https://YOUR_ACTUAL_DNS_NAME/health`,
`https://YOUR_ACTUAL_DNS_NAME/ready`, and
`https://YOUR_ACTUAL_DNS_NAME/docs`. Do not disable TLS verification. If HTTPS
is not ready, check DNS, Azure firewall rules and Caddy logs:

```bash
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval logs --tail=100 caddy api
```

Open the root HTTPS URL to run the live multi-scenario dashboard when evaluation hooks are enabled.

On a local Node.js 24 checkout of this repository, execute the API-only
smoke test (PowerShell):

```powershell
$env:EVAL_BASE_URL = "https://YOUR_ACTUAL_DNS_NAME"
$env:CONFIRM_EVAL_SMOKE = "true"
npm run smoke:eval
```

The smoke creates one synthetic order and verifies role isolation,
idempotency, payment signature and replay handling, async dispatch, SSE
location and ETA, grounded support, and delivery. It leaves a small
disposable fixture. Do not run it against a real customer database.
Without an AI credential it uses the existing grounded local tool fallback;
ETA is approximate without a configured road routing service.

Run the evaluator-scale load test from the same local checkout and PowerShell session:

```powershell
npm run load:eval
```

The default workload creates 300 orders at 3/s with 100 moving riders,
uses a two-minute workload deadline and confirms persisted delivery and
assigned rider through authenticated HTTP reads. It reports p95 dispatch
latency and client-observed invariants, not a historical SQL audit or
real-world delivery capacity. Synthetic fixture records are retained.

## 4. Update and operations

Pull only reviewed/merged changes and re-run `up -d --build --wait` with the
same Compose project and unchanged private environment file:

```bash
cd ~/tomato-dispatch
git pull --ff-only origin main
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval config --quiet
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval up -d --build --wait
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval up -d --force-recreate --no-deps caddy
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval ps
```

Recreate Caddy when `deploy/Caddyfile` changes so the mounted configuration
is re-read. This briefly restarts HTTPS; named certificate and data volumes
are preserved. The proxy compresses static dashboard content with gzip/zstd,
not authenticated API responses or SSE.

Azure Compose enables route-aware batching and surge-aware dispatch by
default. Set `ENABLE_ROUTE_BATCHING=false` or
`ENABLE_SURGE_DISPATCH=false` in `.env.azure` and recreate the API if the
nearest-only baseline is desired. If you have an authorized compatible model
provider, configure `SUPPORT_API_KEY`, `SUPPORT_MODEL` and optionally
`SUPPORT_API_BASE_URL` privately in that file, then rebuild/recreate the API.
Verify `mode: model` in the smoke response. No provider is provisioned by
this stack and no secrets should be shared in chat or GitHub.

Named volumes preserve the PostgreSQL database, Redis AOF, and TLS certificate
data across normal updates; never use `down -v` on the evaluation VM.
Use `sudo docker stats --no-stream` to check resource use and age/latency
metrics from workload tests. The container logs are rotated to cap disk
use. The existing benchmark is synthetic; run a targeted evaluator-scale
test on the cloud instance before publishing performance claims.

For CI only, the separate Compose workflow starts a disposable HTTPS stack
using Caddy's local CA for localhost, trusts that CA in the test client,
runs the same smoke, and removes the disposable volumes afterward.

When the evaluation is over and the evaluator no longer needs access,
stop/deallocate the VM or delete the evaluation resource group after
backing up anything you need. Disks and public IPs may continue using
credit when a VM is stopped; monitor or remove unused resources. Never
remove live evaluation resources before confirming the evaluation is done.


## 5. Private database backups (optional operator task)

The evaluation stack retains fixture data. PostgreSQL is the authoritative
durable store; rider GEO/freshness, cache and invalidations in Redis are
reconstructible via fresh pings. The backup script writes a consistent,
compressed logical PostgreSQL archive to a private directory **outside** the
repository and validates its catalog before publishing the filename. It never
deletes older backups, stops services, or prints configuration secrets.

On the evaluation VM, as the administrator with Docker access:

```bash
cd ~/tomato-dispatch
sudo env BACKUP_DIR=/root/tomato-backups bash scripts/backup-eval.sh
```

For an optional nightly backup, use the root crontab (`sudo crontab -e`)
with the repository's actual absolute location, for example:

```cron
0 3 * * * BACKUP_DIR=/root/tomato-backups /bin/bash /home/azureuser/tomato-dispatch/scripts/backup-eval.sh
```

Confirm that Docker and the script run successfully manually first. The path
must be owned by the executing user with mode 700; backups are private files
(mode 600), **not encrypted offsite storage**. Monitor available disk space,
review retention, and arrange an independently secured offsite copy before
relying on disaster recovery. Keep `.env.azure` and other credentials backed
up separately in an authorized private store. Never commit backup files.

CI restores a backup into a separate disposable database and compares order
counts. To rehearse recovery manually, create a new isolated database rather
than overwriting the live one, restore using `pg_restore --exit-on-error`, and
check migrations, schema, records and application behavior before switching
any configuration. A database count comparison is a smoke check, not proof
of complete disaster recovery. Do not run restore or destructive fault tests
against the live evaluation database.
