-- Existing provisioned restaurants have already been approved by an admin.
-- New self-registered restaurants must wait for an explicit approval.
ALTER TABLE account_credentials
    ADD COLUMN approval_status text NOT NULL DEFAULT 'approved'
        CHECK (approval_status IN ('approved', 'pending')),
    ADD COLUMN approved_at timestamptz,
    ADD COLUMN approved_by uuid REFERENCES actors(id) ON DELETE SET NULL;

CREATE INDEX account_pending_approval_idx
    ON account_credentials(actor_id) WHERE approval_status = 'pending';
