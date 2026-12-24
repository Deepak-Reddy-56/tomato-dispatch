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
