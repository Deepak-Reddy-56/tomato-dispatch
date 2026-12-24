DROP INDEX IF EXISTS dispatch_outbox_pending_idx;
DROP INDEX IF EXISTS dispatch_outbox_due_idx;

ALTER TABLE dispatch_outbox
    DROP COLUMN IF EXISTS locked_until,
    DROP COLUMN IF EXISTS attempts,
    DROP COLUMN IF EXISTS published_at;

CREATE INDEX dispatch_outbox_due_idx
    ON dispatch_outbox (next_attempt_at, created_at)
    WHERE dispatch_completed_at IS NULL;
