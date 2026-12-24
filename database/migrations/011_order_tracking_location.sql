ALTER TABLE orders
    ADD COLUMN delivery_latitude DOUBLE PRECISION,
    ADD COLUMN delivery_longitude DOUBLE PRECISION,
    ADD CONSTRAINT orders_delivery_location_pair_check
        CHECK ((delivery_latitude IS NULL) = (delivery_longitude IS NULL)),
    ADD CONSTRAINT orders_delivery_latitude_check
        CHECK (delivery_latitude IS NULL OR delivery_latitude BETWEEN -90 AND 90),
    ADD CONSTRAINT orders_delivery_longitude_check
        CHECK (delivery_longitude IS NULL OR delivery_longitude BETWEEN -180 AND 180);
