-- Read only; exact fixture scope via the generated run's Idempotency-Key prefix.
-- psql -qAt -v ON_ERROR_STOP=1 -v run_id=<uuid> -v expected_orders=<n> -f remote-audit.sql
WITH scope AS (
  SELECT o.id, o.status, o.payment_status, o.status_changed_at, o.assigned_rider_id,
    q.created_at AS ready_at
  FROM orders o LEFT JOIN dispatch_outbox q ON q.order_id=o.id
  WHERE o.idempotency_key LIKE 'remote-' || :'run_id' || '-%'
),
offers AS (
  SELECT f.* FROM dispatch_offers f JOIN scope o ON o.id=f.order_id
),
accepted AS (SELECT * FROM offers WHERE status='ACCEPTED'),
reservations AS (
  SELECT rider_id, created_at AS starts, LEAST(expires_at,COALESCE(responded_at,clock_timestamp())) AS ends
  FROM offers
  UNION ALL
  SELECT f.rider_id, f.responded_at, CASE WHEN o.status IN ('DELIVERED','CANCELLED')
    THEN o.status_changed_at ELSE clock_timestamp() END
  FROM accepted f JOIN scope o ON o.id=f.order_id
),
events AS (
  SELECT rider_id,starts AS at,1 AS change FROM reservations WHERE ends>starts
  UNION ALL
  SELECT rider_id,ends AS at,-1 AS change FROM reservations WHERE ends>starts
),
grouped_events AS (SELECT rider_id,at,sum(change) AS change FROM events GROUP BY rider_id,at),
loads AS (SELECT rider_id,sum(change) OVER (PARTITION BY rider_id ORDER BY at) AS load FROM grouped_events),
peaks AS (SELECT rider_id,max(load) AS peak FROM loads GROUP BY rider_id),
timings AS (
  SELECT o.id,
    extract(epoch FROM (min(f.created_at)-o.ready_at))*1000 AS first_offer_ms,
    extract(epoch FROM (min(f.responded_at) FILTER (WHERE f.status='ACCEPTED')-o.ready_at))*1000 AS accepted_ms
  FROM scope o LEFT JOIN offers f ON f.order_id=o.id GROUP BY o.id,o.ready_at
),
counts AS (
  SELECT
    (SELECT count(*) FROM scope) AS orders,
    (SELECT count(*) FROM scope WHERE payment_status='SUCCEEDED') AS paid,
    (SELECT count(*) FROM scope WHERE assigned_rider_id IS NOT NULL) AS assigned,
    (SELECT count(*) FROM scope WHERE status='DELIVERED') AS delivered,
    (SELECT count(*) FROM accepted) AS accepted_offers,
    (SELECT count(*)-count(DISTINCT order_id) FROM accepted) AS duplicate_assignments,
    (SELECT count(*) FROM accepted a JOIN scope o ON o.id=a.order_id
      WHERE o.assigned_rider_id IS DISTINCT FROM a.rider_id) AS rider_mismatches,
    (SELECT count(*) FROM offers WHERE status='EXPIRED') AS expired_offers,
    (SELECT COALESCE(max(peak),0) FROM peaks) AS peak_rider_load,
    (SELECT count(*) FROM peaks JOIN riders r ON r.actor_id=peaks.rider_id WHERE peak>r.capacity) AS capacity_violations,
    (SELECT round(avg(first_offer_ms)) FROM timings) AS avg_first_offer_ms,
    (SELECT round(percentile_cont(0.95) WITHIN GROUP (ORDER BY first_offer_ms)) FROM timings) AS p95_first_offer_ms,
    (SELECT round(percentile_cont(0.99) WITHIN GROUP (ORDER BY first_offer_ms)) FROM timings) AS p99_first_offer_ms,
    (SELECT round(percentile_cont(0.95) WITHIN GROUP (ORDER BY accepted_ms)) FROM timings) AS p95_ready_to_accept_ms
),
report AS (
  SELECT :'run_id' AS run_id, :'expected_orders'::int AS expected_orders, counts.*,
    orders=:'expected_orders'::int AND orders=paid AND orders=assigned AND orders=delivered
    AND orders=accepted_offers AND duplicate_assignments=0 AND rider_mismatches=0 AND capacity_violations=0
    AS audit_passed
  FROM counts
)
SELECT jsonb_pretty(to_jsonb(report)) FROM report;
