CREATE TABLE riders (
    actor_id UUID PRIMARY KEY REFERENCES actors(id) ON DELETE CASCADE,
    capacity SMALLINT NOT NULL DEFAULT 2 CHECK (capacity > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
