import { pool } from "../../config/database.js";
import type { AnalyticsPeriod } from "../restaurants/restaurantAnalytics.js";

type DiscountRow = { id: string; name: string; price_cents: number; units_sold: string; fulfilled_orders: string; observed_at: Date };

// Read-only scenario. All sales rows and catalog rows are constrained to the
// authenticated restaurant; zero-sale items are included. Current promos
// are excluded so this never suggests silently replacing an existing promo.
export async function previewDiscounts(restaurantId: string, days: AnalyticsPeriod, percent: number) {
  const { rows } = await pool.query<DiscountRow>(
    `WITH fulfilled AS MATERIALIZED (
        SELECT id FROM orders WHERE restaurant_id=$1 AND delivery_confirmation_required
          AND status='DELIVERED' AND payment_status='SUCCEEDED'
          AND created_at >= (((statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
             - ($2::int-1))::timestamp AT TIME ZONE 'Asia/Kolkata')
          AND created_at <= statement_timestamp()
      ), quantities AS (
        SELECT i.menu_item_id,sum(i.quantity)::bigint AS units_sold FROM order_items i
        JOIN fulfilled f ON f.id=i.order_id GROUP BY i.menu_item_id
      )
      SELECT m.id,m.name,m.price_cents,COALESCE(q.units_sold,0)::bigint AS units_sold,
        (SELECT count(*) FROM fulfilled) AS fulfilled_orders,statement_timestamp() AS observed_at
      FROM menu_items m LEFT JOIN quantities q ON q.menu_item_id=m.id
      WHERE m.restaurant_id=$1 AND m.active AND m.available
        AND (m.discount_percent=0 OR m.discount_ends_at<=statement_timestamp())
        AND m.price_cents::bigint*$3::int>=100
      ORDER BY COALESCE(q.units_sold,0),m.id LIMIT 3`, [restaurantId, days, percent],
  );
  const count = Number(rows[0]?.fulfilled_orders ?? 0);
  return {
    observed_at: (rows[0]?.observed_at ?? new Date()).toISOString(),
    period_days: days, fulfilled_orders: count, evidence: count >= 5 ? "observed_low_volume" as const : "limited_history" as const,
    candidates: rows.map(row => {
      const savings = Math.floor(row.price_cents * percent / 100);
      return { item_id: row.id, name: row.name, units_sold: Number(row.units_sold), base_price_cents: row.price_cents,
        proposed_discount_percent: percent, savings_cents: savings, proposed_price_cents: row.price_cents - savings };
    }),
  };
}
