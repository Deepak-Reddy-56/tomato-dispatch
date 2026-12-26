-- Temporary kitchen availability is independent of catalog activation.
-- Existing items remain orderable until an owner marks them unavailable.
ALTER TABLE menu_items ADD COLUMN available boolean NOT NULL DEFAULT true;
