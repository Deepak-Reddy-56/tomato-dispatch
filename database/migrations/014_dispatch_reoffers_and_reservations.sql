-- Allow a rider to be offered an order again after the cooldown; preserve
-- one pending offer per order and retain historical attempts for audit.
ALTER TABLE dispatch_offers DROP CONSTRAINT dispatch_offers_order_rider_unique;
CREATE INDEX dispatch_offers_order_rider_history_idx
    ON dispatch_offers (order_id, rider_id, responded_at DESC);
CREATE INDEX dispatch_offers_pending_rider_expiry_idx
    ON dispatch_offers (rider_id, expires_at)
    WHERE status = 'PENDING';
CREATE UNIQUE INDEX dispatch_offers_one_accepted_per_order_idx
    ON dispatch_offers (order_id)
    WHERE status = 'ACCEPTED';
