-- Application orders require a customer handoff; credential-free evaluator
-- orders retain the original API contract. Preserve completed historical orders.
ALTER TABLE orders ADD COLUMN delivery_confirmation_required boolean NOT NULL DEFAULT false;
UPDATE orders o SET delivery_confirmation_required = true
WHERE EXISTS (SELECT 1 FROM account_credentials c WHERE c.actor_id = o.customer_id);

CREATE TABLE delivery_handoffs (
    order_id uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
    request_id uuid NOT NULL UNIQUE,
    rider_id uuid NOT NULL REFERENCES riders(actor_id),
    requested_at timestamptz NOT NULL,
    expires_at timestamptz NOT NULL CHECK (expires_at > requested_at),
    confirmed_at timestamptz,
    CHECK (confirmed_at IS NULL OR (confirmed_at >= requested_at AND confirmed_at < expires_at))
);
