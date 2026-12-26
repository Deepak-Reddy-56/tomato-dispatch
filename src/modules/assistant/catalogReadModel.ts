import { pool } from "../../config/database.js";
import { menuDto, type MenuRow } from "../restaurants/restaurantCommerceService.js";

// No customer-specific/private columns. A single, bounded query over approved
// pickup-ready kitchens. All predicates and sort expressions are server-owned.
export async function findCatalog(input: { dealsOnly: boolean; budgetCents?: number; dish?: string }) {
  const { rows } = await pool.query<MenuRow & { restaurant_id: string; restaurant_name: string; observed_at: Date }>(
    `WITH catalog AS (
      SELECT m.id,m.name,m.price_cents,m.discount_percent,m.discount_ends_at,m.available,
        m.restaurant_id,c.display_name AS restaurant_name,p.revision AS photo_revision,
        statement_timestamp() AS observed_at,
        CASE WHEN m.discount_percent>0 AND m.discount_ends_at>statement_timestamp()
          THEN (m.price_cents::bigint*m.discount_percent/100)::int ELSE 0 END AS savings
      FROM menu_items m
      JOIN account_credentials c ON c.actor_id=m.restaurant_id AND c.approval_status='approved'
      JOIN actors a ON a.id=c.actor_id AND a.role='restaurant'
      JOIN restaurant_locations l ON l.restaurant_id=m.restaurant_id
      LEFT JOIN menu_item_photos p ON p.menu_item_id=m.id
      WHERE m.active AND m.available
        AND ($2::text IS NULL OR strpos(lower(m.name),lower($2))>0)
        AND (NOT $1::boolean OR (m.discount_percent>0 AND m.discount_ends_at>statement_timestamp()))
    )
    SELECT * FROM catalog WHERE ($3::int IS NULL OR price_cents-savings <= $3)
    ORDER BY CASE WHEN $1::boolean THEN discount_percent ELSE 0 END DESC,
      CASE WHEN $1::boolean THEN savings ELSE 0 END DESC,
      price_cents-savings ASC,id LIMIT 8`,
    [input.dealsOnly, input.dish ?? null, input.budgetCents ?? null],
  );
  const now = rows[0]?.observed_at ?? new Date();
  return {
    observed_at: now.toISOString(),
    items: rows.map(row => ({
      ...menuDto(row, now.getTime()), restaurant_id: row.restaurant_id, restaurant_name: row.restaurant_name,
    })),
  };
}
