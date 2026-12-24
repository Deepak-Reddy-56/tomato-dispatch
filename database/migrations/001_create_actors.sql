create table actors(
    id UUID primary key,
    role text not null check (role in ('customer', 'restaurant', 'rider', 'admin')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);