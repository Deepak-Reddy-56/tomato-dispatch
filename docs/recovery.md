# Recovery and failure testing

The evaluation stack has one API/worker process, PostgreSQL, Redis and Caddy.
PostgreSQL is the source of truth for transitions, payment, assignments and
outbox jobs. Redis holds expiring rider presence, GEO coordinates and tracking
invalidations. Dependency outages are not claimed to be zero-downtime.

The API's PostgreSQL pool handles idle connection errors and bounds connection
acquisition time. Redis rejects commands when disconnected instead of queueing
them indefinitely. During a Redis outage the readiness endpoint is unavailable
(503); dispatch cannot reserve or accept an offer based on guessed presence.
Committed order changes can still succeed, and tracking can still report the
stored status and rider assignment, with unavailable location/ETA. Once
Redis reconnects, fresh pings and SSE resume. PostgreSQL outages make
readiness fail; the pool reconnects to the restored datastore. Health is
process liveness, not dependency availability.

## Disposable Compose recovery test

The GitHub Actions Azure Compose workflow runs `npm run test:recovery`
only against its **disposable localhost project** named `tomato-ci`. The
script requires explicit `CONFIRM_RECOVERY_TEST=true` and localhost HTTPS.
It intentionally kills the API process and stops/restarts Redis and
PostgreSQL, and uses real 30-second offer and 60-second rider expiry windows.
It creates two synthetic orders at separate synthetic coordinates and checks:

1. An unassigned READY order and an issued pending offer survive abrupt API
   process death. Order idempotency and signed payment replay remain correct.
2. Accepting the expired offer returns 409; another rider accepts the
   replacement once, idempotently. A queued order is dispatched when a rider
   appears after recovery.
3. The API reports 503 readiness during a Redis outage, retains authoritative
   order status through pickup without inventing coordinates/ETA, and
   resumes both snapshot and live SSE updates after fresh pings.
4. PostgreSQL outage degrades readiness and recovers without restarting the
   API or losing the assignment.
5. A silent rider's location expires after 60 seconds; a fresh ping restores
   tracking. Both orders reach DELIVERED.

The CI stack is disposed after testing. The script never targets the shared
public Azure service. Its elapsed time is not a production recovery-time
guarantee. Do not run destructive recovery tests while evaluators or other
users are accessing the public deployment. Full VM failure, multi-region recovery and persistent volume loss are outside
this single-VM fault-injection test. A separate Compose CI step creates and
restores a logical PostgreSQL backup into a disposable database and compares
order counts; see the [deployment backup guide](azure-deployment.md#5-private-database-backups-optional-operator-task).
The public deployment should be smoke-tested after reviewed code changes; never remove its named volumes.
