CREATE TABLE payment_events (
    event_id TEXT PRIMARY KEY,
    order_id UUID NOT NULL REFERENCES orders(id),
    amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
    payload_hash CHAR(64) NOT NULL
        CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    received_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX payment_events_order_id_idx
    ON payment_events (order_id);
