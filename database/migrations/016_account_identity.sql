-- Evaluation actors remain credential-free. Real application accounts have
-- exactly one identity tied to the existing actor/role.
CREATE TABLE account_credentials (
    actor_id uuid PRIMARY KEY REFERENCES actors(id) ON DELETE CASCADE,
    email text NOT NULL UNIQUE CHECK (email = lower(email)),
    display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 100),
    password_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE account_sessions (
    token_hash text PRIMARY KEY,
    actor_id uuid NOT NULL REFERENCES account_credentials(actor_id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX account_sessions_actor_idx ON account_sessions(actor_id, expires_at);
CREATE INDEX account_sessions_expiry_idx ON account_sessions(expires_at);
CREATE INDEX orders_customer_recent_idx ON orders(customer_id, created_at DESC, id DESC);
CREATE INDEX orders_restaurant_recent_idx ON orders(restaurant_id, created_at DESC, id DESC);
CREATE INDEX orders_rider_recent_idx ON orders(assigned_rider_id, created_at DESC, id DESC);
CREATE INDEX orders_recent_idx ON orders(created_at DESC, id DESC);
