CREATE FUNCTION require_order_delivery_location()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.delivery_latitude IS NULL OR NEW.delivery_longitude IS NULL THEN
        RAISE EXCEPTION 'Orders require a delivery location'
            USING ERRCODE = '23514',
                  CONSTRAINT = 'orders_delivery_location_required';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER orders_require_delivery_location
BEFORE INSERT ON orders
FOR EACH ROW
EXECUTE FUNCTION require_order_delivery_location();
