-- One bounded, re-encoded image per item. Separate from the hot ordering row.
CREATE TABLE menu_item_photos (
    menu_item_id uuid PRIMARY KEY REFERENCES menu_items(id) ON DELETE CASCADE,
    revision uuid NOT NULL,
    webp bytea NOT NULL CHECK (octet_length(webp) BETWEEN 1 AND 307200),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX menu_items_restaurant_active_idx ON menu_items (restaurant_id,id) WHERE active;
