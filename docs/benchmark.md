# 50,000-order benchmark

The problem statement specifies **50,000 orders per day per city**. With an eight-hour active window:

```
50,000 / (8 × 60 × 60) = 1.736111 orders/second
```

This is an average, not a peak SLA. Test uniform arrival rates, overload and burst behavior separately. The benchmark is restricted to disposable loopback PostgreSQL/Redis and a non-production environment with evaluation hooks enabled. It creates and deletes its own fixture actors, orders, offers and payments. Do not share its database with a live application or run multiple instances on the same benchmark DB. Start services and apply migrations first.

## Run

PowerShell (Windows):

```powershell
$env:ENABLE_EVAL_HOOKS = "true"
Remove-Item Env:BENCH_RATE -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force benchmark-results | Out-Null

# Full 50,000-order creation API burst (no payments or dispatch).
$env:BENCH_MODE = "creation"
$env:BENCH_PROFILE = "burst"
$env:BENCH_ORDERS = "50000"
$env:BENCH_REPORT = "benchmark-results/creation-50000.json"
npm run benchmark

# Full 50,000-order lifecycle, 20x average, ~24 min of scheduled arrivals.
$env:BENCH_MODE = "dispatch"
$env:BENCH_PROFILE = "stress"
$env:BENCH_REPORT = "benchmark-results/dispatch-50000.json"
npm run benchmark
```

For a shorter smoke test, set `BENCH_ORDERS=600`. Set `BENCH_PROFILE=average` and `BENCH_ORDERS=50000` to schedule the entire eight-hour workload at the average rate. Bash/macOS/Linux users can prefix the command with env assignments:

```sh
ENABLE_EVAL_HOOKS=true BENCH_ORDERS=600 BENCH_PROFILE=stress npm run benchmark
```

Do not confuse the creation-only burst with complete dispatch. The default is the full lifecycle with 50,000 orders and a paced stress profile. Delivery is accelerated on purpose; at the default 100 ms synthetic hold, this measures API dispatch/transaction throughput, not delivery travel time or staffing needs.

| Profile | Offered rate | Scheduled duration for 50k |
| --- | ---: | ---: |
| average | 1.736/s | 8 h |
| peak | 17.361/s | 48 min |
| stress | 34.722/s | 24 min |
| burst | bounded closed loop, no pace | workload dependent |

All profiles use a bounded producer pool; the paced profiles schedule arrivals against absolute deadlines and measure the lag when the pool cannot keep up. A burst measures capacity rather than an arrival SLA.

### Configuration

| Environment variable | Default | Purpose |
| --- | --- | --- |
| BENCH_MODE | dispatch | dispatch or creation |
| BENCH_ORDERS | 50000 | 1–100000 orders |
| BENCH_PROFILE | stress | average, peak, stress or burst |
| BENCH_RATE | profile rate | optional explicit orders/sec (0.1–1000) |
| BENCH_RIDERS | 100 | 1–1000 fixture riders, capacity 2 (creation uses zero) |
| BENCH_CONCURRENCY | 25 | 1–200 producer pipelines |
| BENCH_DELIVERY_MS | 100 | synthetic pickup-to-delivery hold |
| BENCH_DRAIN_SECONDS | 120 | maximum wait after producers finish |
| BENCH_TIMEOUT_SECONDS | derived | whole-workload upper bound |
| BENCH_REPORT | unset | optional new JSON file, never overwrites |
| DISPATCH_POLL_MS | 250 | 100–5000; wait between worker cycles (restart required) |

The locally issued evaluation JWTs are valid for one hour. For the eight-hour profile, the benchmark renews its **own fixture actor** tokens using the local test JWT secret, with no new public authentication endpoint. Rider heartbeats are independent of delivery holds, so they still run every five seconds.

## Measurements and invariants

- Per-operation HTTP latency: p50/p95/p99/max/mean, request count and failures. Request reservoirs are capped at 20,000 samples **per operation**, so high-volume endpoint percentiles are sampled; all dispatch and lifecycle samples are retained.
- Arrival schedule lag, achieved producer/complete throughput, and headroom vs the average. `target_arrival_rate_met` uses at least 95% of the configured producer rate and p95 arrival lag at most 1s; it is a diagnostic, not a correctness assertion or contractual SLA.
- Ready-to-first-offer and ready-to-accept from PostgreSQL timestamps; client READY-to-accepted latency includes HTTP/polling. These are different measurements.
- Server-process CPU, sampled peak RSS/heap and PG pool utilization, event loop delay, worker cycles and failures. The load generator is a separate process. Statistics include server startup and shutdown; sampled peaks may miss brief spikes.
- PostgreSQL and Redis counter deltas and Redis memory. These are datastore-wide counters (the PostgreSQL statistics collector can lag); use an isolated instance. They are not query-level timings or process CPU statistics for either datastore.
- SQL audit of actual final orders, payment status and accepted offer count, order/offer rider agreement, duplicate assignments, and peak overlapping capacity reservations/assignments per rider. The event sweep groups simultaneous timestamps before calculating loads. The benchmark fails on invariant violations and cleans up fixture rows.

A passing report confirms correctness for this synthetic run. It does not establish a production SLA, city-scale routing performance, a realistic rider fleet size or an eight-hour endurance result unless that profile was actually run. ETA routing, SSE fanout and external AI latency are separate workloads.

## Compare worker polling intervals

Run the same paced workload twice using identical order/rider/rate settings, once with `DISPATCH_POLL_MS=1000` and once with `DISPATCH_POLL_MS=250`. Compare the **database ready-to-first-offer** and **ready-to-accept** latency alongside worker cycles, CPU and PG pool waiting. Repeat on the same machine and use an isolated database. An interval change cannot change order locks, rider capacity or expiry rules.

The ordinary CI workflow runs a short paced smoke test, not the long 50k job. Inspect JSON locally before selecting production tuning.

### Measured polling comparison

Local isolated PostgreSQL 16.16 and Redis 7.0.15, Node 24, 600 full lifecycle orders, 100 riders, 34.722 arrivals/s, 25 producers, 100 ms simulated delivery hold. One run per setting, same fixture size, no external routing or AI. Measurements below are illustrative and should be repeated on the deployment infrastructure.

| Metric | 1000 ms polling | 250 ms polling |
| --- | ---: | ---: |
| Delivered | 600 | 600 |
| Elapsed seconds | 18.07 | 17.86 |
| Completed deliveries/s | 33.21 | 33.59 |
| DB ready-to-first-offer P95 | 1040.57 ms | 270.06 ms |
| DB ready-to-accept P95 | 1292.55 ms | 613.54 ms |
| API mean CPU (% of one core) | 35.73% | 35.34% |
| Sampled peak API RSS | 214.25 MiB | 216.23 MiB |
| Worker cycles | 17 | 65 |
| Duplicate assignments | 0 | 0 |
| Historical capacity violations | 0 | 0 |
| Peak combined pending/active rider load | 2 | 2 |

Based on that trade-off, the default poll interval is 250 ms; the original 1000 ms remains an environment override. The shorter interval means up to four idle queue checks per second rather than one, so monitor deployments with additional workers. The latency improvement is not a throughput or production SLA claim.

During profiling, the historical capacity audit caught backdated offer timestamps caused by PostgreSQL's transaction-start `now()`. New offers record a single actual reservation wall-clock timestamp after locking the rider; their 30s expiry is derived from that same timestamp. After the fix, both runs' interval audits passed. Existing historical records are intentionally not rewritten.

### Daily-volume creation and high-rate lifecycle checks

Using the same isolated services:

| Workload | Completed | Elapsed | Completed/s | P95 |
| --- | ---: | ---: | ---: | ---: |
| Creation-only burst, 25 producers | 50,000 / 50,000 | 21.39 s | 2,337.09 | 16.92 ms create HTTP |
| Full lifecycle, 100 arrivals/s, 100 riders, 250 ms polling | 3,000 / 3,000 | 30.70 s | 97.72 | 678.33 ms ready-to-accept (DB) |

The 50,000 creation burst had no request failures; creation HTTP P99 was 26.19 ms (sampled from 20,000 requests), API peak RSS was 265.57 MiB, and peak sampled pool waiting was 15. The 3,000 lifecycle run met the requested arrival rate and had no duplicate assignments, capacity violations or worker errors. It retained the 100 ms synthetic delivery hold and recorded peak combined rider load of 2.

### Full 50,000-order accelerated lifecycle run

```powershell
$env:ENABLE_EVAL_HOOKS = "true"
$env:BENCH_MODE = "dispatch"
$env:BENCH_ORDERS = "50000"
$env:BENCH_RATE = "100"
$env:BENCH_RIDERS = "100"
$env:DISPATCH_POLL_MS = "250"
$env:BENCH_DRAIN_SECONDS = "180"
$env:BENCH_REPORT = "benchmark-results/dispatch-50000-rate100.json"
npm run benchmark
```

**Observed result: passed.** The 100 orders/sec profile scheduled 50,000 arrivals over 500 seconds and completed all deliveries in 500.80 seconds (8m 20.8s). The load generator used 25 concurrent producer pipelines, 100 riders of capacity two, separate five-second rider location pings and 100 ms synthetic delivery holds. These are same-host, accelerated functional workload measurements, not real travel times.

| Metric | Observed |
| --- | ---: |
| Orders created / paid / assigned / delivered | 50,000 each |
| Accepted offers | 50,000 |
| Delivered/s | 99.84 |
| Headroom vs 1.736 orders/s average | 57.51x |
| Arrival-schedule lag P95 | 0.19 ms |
| DB READY → first offer P95 / P99 | 305.98 / 334.68 ms |
| DB READY → accept P95 / P99 | 645.98 / 692.14 ms |
| Client create-to-delivered P95 / P99 | 763.88 / 815.27 ms |
| Create order HTTP P95 / P99 (sampled) | 5.26 / 14.38 ms |
| Duplicate assignments / rider mismatches / capacity violations | 0 / 0 / 0 |
| Peak combined pending/active rider load | 2 |
| Location pings | 10,013 |
| HTTP failures / dispatch worker errors / PG deadlocks | 0 / 0 / 0 |
| API peak sampled RSS | 311.39 MiB |
| API peak sampled heap | 196.58 MiB |
| API average CPU (% of one core) | 42.32% |
| API event loop P95 | 20.68 ms |
| PG peak sampled pool waiting | 26 |
| Redis commands processed | 538,749 |
| Redis evicted keys | 0 |

All fixture records were removed after the audit. CI, all 37 tests, build/typecheck and the original 300-order simulator also passed with the tuned poll interval. The 300-order local simulator finished in 4.27s with a client dispatch P95 of 2.291s.

Raw JSON reports (no actor credentials or personal data):

- [600 orders, 1000 ms polling](benchmarks/poll-1000ms-600.json)
- [600 orders, 250 ms polling](benchmarks/poll-250ms-600.json)
- [3,000 complete lifecycle orders](benchmarks/dispatch-3000.json)
- [50,000 creation-only orders](benchmarks/creation-50000.json)
- [50,000 complete lifecycle orders](benchmarks/dispatch-50000.json)

The full-volume test exercises payment verification, order state transitions, dispatch, capacity and location ingestion. It is compressed into 8m 20.8s, not an eight-hour soak test; tracking fanout, external model/routing calls, production-scale travel times and production network latency were not benchmarked. Redis counters show actual usage, but the test does not isolate Redis caching's impact versus an alternative design.


## Public HTTPS endurance profile

The remote runner uses the evaluation API only, with no database or JWT credentials on the load generator. The default `npm run load:eval` remains the 300-order, 100-rider, 3/s workload with a 120-second deadline. A longer actual-cloud test is useful for detecting resource growth, stale riders and sustained queue lag rather than extrapolating a short burst.

### Measured Azure pilot (December 25, 2026)

User-run public HTTPS workload with both route batching and surge-aware policies enabled, Azure 2-vCPU/4-GiB VM, 300 orders at 3/s and 100 moving riders:

| Metric | Observed |
| --- | ---: |
| Delivered / assigned | 300 / 300 |
| Workload / final HTTP audit elapsed | 109.25 / 116.76 s |
| Client READY submitted to accepted P95 | 7,859 ms |
| DB READY to first offer mean / P95 | 160 / 283 ms |
| DB READY to accepted P95 | 6,508 ms |
| Observed duplicate assignments | 0 |
| Historical capacity violations (scoped database audit) | 0 |
| Peak combined reservation/assignment load | 2 |

The database timing and capacity audit were scoped to the most recent 300 orders at the pilot coordinates. Separate percentiles cannot be subtracted to isolate the network. The pilot passed; it is not an endurance result or a real delivery SLA.

### Run a fifteen-minute paced workload

Run from your laptop, on the isolated evaluation deployment. Do not run any other workload or demo simultaneously. If repeating against the same location, wait at least 60 seconds after the previous run's final rider ping and ensure no outstanding orders are left from a failed attempt.

```powershell
$env:EVAL_BASE_URL = "https://YOUR_ACTUAL_DNS_NAME"
$env:CONFIRM_EVAL_SMOKE = "true"
$env:REMOTE_ORDERS = "2700"
$env:REMOTE_RIDERS = "100"
$env:REMOTE_RATE = "3"
$env:REMOTE_DEADLINE_SECONDS = "1020"
$env:REMOTE_LAT = "12.60"
$env:REMOTE_LNG = "77.60"
npm run load:eval
```

This schedules 2,700 orders at 3/s over approximately 900 seconds (1.73 times the 8-hour average), with 120 seconds of workload headroom plus a separate final HTTP audit. It generates roughly five-second location pings and subsecond offer polls per rider, signs mock payments, advances each order and checks the final delivery and assigned rider. Synthetic delivery holds remain 100 ms. The runner prints a progress line every 30 seconds, arrival schedule lag, achieved producer rate, client READY-to-accept percentiles and sampled endpoint latencies/counts/failures. The `target_arrival_rate_met` field is diagnostic, not a correctness assertion. A passed run must still deliver every order with no detected client invariant violations.

The default near coordinates are unchanged; the endurance profile uses a separate location from the Azure pilot. `REMOTE_ORDERS` supports up to 10,000; `REMOTE_DEADLINE_SECONDS` up to 3,000 to leave margin for one-hour actor JWT expiry and subsequent audit. It must accommodate the schedule plus at least ten seconds of drain time. Long audits on extremely slow connections may still outlast a token. A fresh run UUID is generated unless explicitly supplied via `REMOTE_RUN_ID`; never reuse one. No benchmark operation alters the dispatch policy. Fixtures are retained intentionally for audit.

### Historical database audit for this run

Copy the run ID from the client output. On the VM, pull the reviewed benchmark script changes (the containers need not be rebuilt for script-only changes) and run:

```bash
cd ~/tomato-dispatch
git pull --ff-only origin main
read -r -p "Run ID: " run_id
sudo docker compose --env-file .env.azure -f compose.azure.yaml -p tomato-eval \
  exec -T postgres psql -U tomato -d tomato -qAt -v ON_ERROR_STOP=1 \
  -v run_id="$run_id" -v expected_orders=2700 -f - < scripts/remote-audit.sql
```

The query reads only order rows whose idempotency key carries that run UUID. It confirms exactly the expected number of paid, assigned, delivered orders and accepted offers; counts duplicate assignments, rider mismatches, expired offers and historical capacity violations; and reports database offer/accept percentiles. `audit_passed` must be true. Capacity is audited over the run's reservation/assignment intervals, not unrelated real customers; the environment must be isolated. GitHub Actions validates this exact audit against a short disposable HTTPS workload.

While the test runs, use a separate VM SSH terminal to sample container resource use:

```bash
sudo docker stats --no-stream
```

Take samples at the start, middle and end. These are sampled readings, not a guaranteed peak or proof of an eight-hour SLA. Run results should be captured before making further dispatch tuning decisions.

### Measured Azure 15-minute workload (December 25, 2026)

The public HTTPS endurance run (ID `ab15cd6c-8008-4561-8199-483be7130c2b`) completed at the requested 3 arrivals/s with 100 moving riders.

| Measurement | Result |
| --- | ---: |
| Orders paid / assigned / delivered / accepted offers | 2,700 each |
| Workload / HTTP audit elapsed | 903.14 / 916.37 s |
| Total HTTP requests / failures | 127,558 / 0 |
| Achieved producer rate / completed orders/s | 3 / 2.99 |
| Arrival schedule lag P95 | 13.48 ms |
| Client READY to accept P50 / P95 / P99 | 1,033 / 1,501 / 1,776 ms |
| DB READY to first offer mean / P95 / P99 | 141 / 255 / 268 ms |
| DB READY to accept P95 | 1,402 ms |
| Historical duplicate assignments / rider mismatches / capacity violations | 0 / 0 / 0 |
| Expired offers / peak rider load | 0 / 2 |
| Rider location pings / offer polling requests | 15,817 / 90,129 |

Every historical audit assertion passed. The seven high-volume API operation P95 values ranged from 121.03 ms (get order) to 199.52 ms (location ping). Post-run container memory was API 110.30 MiB, PostgreSQL 35.99 MiB, Redis 4.207 MiB, Caddy 14.25 MiB (approximately 164.75 MiB total). No in-run resource samples were recorded; these are **not** peak utilization. These synthetic 15-minute results do not establish an eight-hour SLA, actual travel times or sustained peak-hour capacity.
