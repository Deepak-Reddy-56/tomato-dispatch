import { photoUrl } from "./photoUrl.js";
import { pool, withTransaction } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";
import { calculateMenuPrice, canDiscount, type CatalogPrice } from "./menuPricing.js";

export type MenuRow = CatalogPrice & { id: string; name: string; available: boolean; photo_revision?: string | null };
export function menuDto(row: MenuRow, now: number, showUnavailablePromotion = false) {
  // A customer cannot redeem a promotion on an unavailable item; the
  // restaurant owner may still inspect and end the original promotion.
  const price = calculateMenuPrice(row.available || showUnavailablePromotion
    ? row : { price_cents: row.price_cents }, now);
  return { id: row.id, name: row.name, available: row.available, ...(row.photo_revision !== undefined ? { photo_url: photoUrl(row.id, row.photo_revision) } : {}), ...price };
}

export async function setMenuAvailability(restaurantId: string, itemId: string, available: boolean) {
  // UPDATE takes the same row lock used by checkout's FOR SHARE and promotion
  // edits. Returning an empty result for foreign IDs avoids enumeration.
  const { rows: [item] } = await pool.query<MenuRow>(
    `UPDATE menu_items SET available=$3
     WHERE id=$1 AND restaurant_id=$2 AND active
     RETURNING id,name,price_cents,discount_percent,discount_ends_at,available`,
    [itemId, restaurantId, available],
  );
  if (!item) throw Errors.notFound("Menu item");
  return menuDto(item, Date.now(), true);
}

/** Replace only the catalog's base price; order-item price snapshots are immutable. */
export async function setMenuPrice(restaurantId: string, itemId: string, priceCents: number) {
  return withTransaction(async client => {
    const { rows: [item] } = await client.query<MenuRow>(
      `SELECT id,name,price_cents,discount_percent,discount_ends_at,available
       FROM menu_items WHERE id=$1 AND restaurant_id=$2 AND active FOR UPDATE`,
      [itemId, restaurantId],
    );
    if (!item) throw Errors.notFound("Menu item");

    // The same lock serializes promotion edits and checkout's FOR SHARE read.
    // Keep percentage and expiry unchanged; do not silently invalidate a deal.
    const now = Date.now();
    const discount = item.discount_percent ?? 0;
    const promotionActive = discount > 0 && item.discount_ends_at != null
      && item.discount_ends_at.getTime() > now;
    if (promotionActive && !canDiscount(priceCents, discount))
      throw Errors.conflict("PROMOTION_TOO_SMALL", "End or change the active discount before setting this price.");

    const { rows: [updated] } = await client.query<MenuRow>(
      `UPDATE menu_items SET price_cents=$3
       WHERE id=$1 AND restaurant_id=$2 AND active
       RETURNING id,name,price_cents,discount_percent,discount_ends_at,available`,
      [itemId, restaurantId, priceCents],
    );
    return menuDto(updated, now, true);
  });
}

export async function setMenuPromotion(
  restaurantId: string,
  itemId: string,
  promotion: { discount_percent: number; duration_hours: number } | null,
) {
  return withTransaction(async client => {
    const { rows: [item] } = await client.query<MenuRow>(
      "SELECT id,name,price_cents,available FROM menu_items WHERE id=$1 AND restaurant_id=$2 AND active FOR UPDATE",
      [itemId, restaurantId],
    );
    // Same response for absent item or another restaurant's item.
    if (!item) throw Errors.notFound("Menu item");
    if (promotion && !item.available)
      throw Errors.conflict("MENU_ITEM_UNAVAILABLE", "Make the item available before publishing a discount.");
    if (promotion && !canDiscount(item.price_cents, promotion.discount_percent))
      throw Errors.badRequest("PROMOTION_TOO_SMALL", "The discount must save at least one cent.");

    const { rows: [updated] } = await client.query<MenuRow>(
      `UPDATE menu_items SET discount_percent=$3::smallint,
         discount_ends_at=CASE WHEN $3::smallint=0 THEN NULL ELSE clock_timestamp()+$4::int*interval '1 hour' END
       WHERE id=$1 AND restaurant_id=$2
       RETURNING id,name,price_cents,discount_percent,discount_ends_at,available`,
      [itemId, restaurantId, promotion?.discount_percent ?? 0, promotion?.duration_hours ?? 0],
    );
    return menuDto(updated, Date.now(), true);
  });
}

export async function listActiveDeals(limit: number) {
  // Only ready, approved application kitchens and meaningful, unexpired deals.
  // Never return account emails, customer data or private business statistics.
  const { rows } = await pool.query<MenuRow & { restaurant_id: string; restaurant_name: string }>(
    `SELECT m.id,m.name,m.price_cents,m.discount_percent,m.discount_ends_at,m.available,
        m.restaurant_id,c.display_name AS restaurant_name,p.revision AS photo_revision
     FROM menu_items m
     LEFT JOIN menu_item_photos p ON p.menu_item_id=m.id
     JOIN account_credentials c ON c.actor_id=m.restaurant_id AND c.approval_status='approved'
     JOIN actors a ON a.id=c.actor_id AND a.role='restaurant'
     JOIN restaurant_locations l ON l.restaurant_id=m.restaurant_id
     WHERE m.active AND m.available AND m.discount_percent>0 AND m.discount_ends_at>statement_timestamp()
     ORDER BY m.discount_percent DESC,m.discount_ends_at,m.id LIMIT $1`, [limit],
  );
  const now = Date.now();
  return rows.map(row => ({
    ...menuDto(row, now), restaurant_id: row.restaurant_id, restaurant_name: row.restaurant_name,
  })).filter(row => row.promotion !== null);
}
