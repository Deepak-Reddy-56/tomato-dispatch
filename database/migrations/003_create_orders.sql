CREATE TABLE orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    customer_id UUID NOT NULL REFERENCES actors(id),
    restaurant_id UUID NOT NULL REFERENCES actors(id),

    status TEXT NOT NULL DEFAULT 'PLACED'
        CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED')),

    payment_status TEXT NOT NULL DEFAULT 'PENDING'
        CHECK (payment_status IN ('PENDING', 'SUCCEEDED', 'FAILED')),

    total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
    idempotency_key TEXT NOT NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT orders_customer_idempotency_key_unique
        UNIQUE (customer_id, idempotency_key)
);