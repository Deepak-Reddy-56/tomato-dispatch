import { pool, withTransaction } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";
import { calculateMenuPrice, canDiscount, type CatalogPrice } from "./menuPricing.js";

export type MenuRow = CatalogPrice & { id: string; name: string };
export function menuDto(row: MenuRow, now: number) {
  return { id: row.id, name: row.name, ...calculateMenuPrice(row, now) };
}

export async function setMenuPromotion(
  restaurantId: string,
  itemId: string,
  promotion: { discount_percent: number; duration_hours: number } | null,
) {
  return withTransaction(async client => {
    const { rows: [item] } = await client.query<MenuRow>(
      "SELECT id,name,price_cents FROM menu_items WHERE id=$1 AND restaurant_id=$2 AND active FOR UPDATE",
      [itemId, restaurantId],
    );
    // Same response for absent item or another restaurant's item.
    if (!item) throw Errors.notFound("Menu item");
    if (promotion && !canDiscount(item.price_cents, promotion.discount_percent))
      throw Errors.badRequest("PROMOTION_TOO_SMALL", "The discount must save at least one cent.");

    const { rows: [updated] } = await client.query<MenuRow>(
      `UPDATE menu_items SET discount_percent=$3::smallint,
         discount_ends_at=CASE WHEN $3::smallint=0 THEN NULL ELSE clock_timestamp()+$4::int*interval '1 hour' END
       WHERE id=$1 AND restaurant_id=$2
       RETURNING id,name,price_cents,discount_percent,discount_ends_at`,
      [itemId, restaurantId, promotion?.discount_percent ?? 0, promotion?.duration_hours ?? 0],
    );
    return menuDto(updated, Date.now());
  });
}

export async function listActiveDeals(limit: number) {
  // Only ready, approved application kitchens and meaningful, unexpired deals.
  // Never return account emails, customer data or private business statistics.
  const { rows } = await pool.query<MenuRow & { restaurant_id: string; restaurant_name: string }>(
    `SELECT m.id,m.name,m.price_cents,m.discount_percent,m.discount_ends_at,
        m.restaurant_id,c.display_name AS restaurant_name
     FROM menu_items m
     JOIN account_credentials c ON c.actor_id=m.restaurant_id AND c.approval_status='approved'
     JOIN actors a ON a.id=c.actor_id AND a.role='restaurant'
     JOIN restaurant_locations l ON l.restaurant_id=m.restaurant_id
     WHERE m.active AND m.discount_percent>0 AND m.discount_ends_at>statement_timestamp()
     ORDER BY m.discount_percent DESC,m.discount_ends_at,m.id LIMIT $1`, [limit],
  );
  const now = Date.now();
  return rows.map(row => ({
    ...menuDto(row, now), restaurant_id: row.restaurant_id, restaurant_name: row.restaurant_name,
  })).filter(row => row.promotion !== null);
}
