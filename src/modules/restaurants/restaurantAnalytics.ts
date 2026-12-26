import { pool } from "../../config/database.js";

export type AnalyticsPeriod = 7 | 30;
export type RestaurantAnalytics = {
  period_days: AnalyticsPeriod;
  timezone: "Asia/Kolkata";
  start_date: string;
  end_date: string;
  observed_at: string;
  summary: {
    placed_orders: number; completed_orders: number; cancelled_orders: number;
    revenue_cents: number; discount_cents: number; average_order_cents: number | null;
  };
  daily: { date: string; placed_orders: number; completed_orders: number; revenue_cents: number }[];
  hourly: { hour: number; placed_orders: number }[];
  top_items: { menu_item_id: string; name: string; quantity: number; revenue_cents: number; discount_cents: number }[];
};

// One bounded MVCC snapshot: a placement-date cohort, today's partial calendar
// day plus the previous N-1 days, using Bengaluru's local time. Only fulfilled
// paid orders contribute sales. No customer identities, coordinates, or raw
// orders are returned. All queries take the server-authorized restaurant ID.
export async function getRestaurantAnalytics(
  restaurantId: string, days: AnalyticsPeriod, rankBy: "quantity" | "revenue" = "quantity",
): Promise<RestaurantAnalytics> {
  const { rows: [row] } = await pool.query<{ analytics: RestaurantAnalytics }>(
    `WITH bounds AS (
        SELECT (statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AS today,
          statement_timestamp() AS observed_at
      ), cohort AS MATERIALIZED (
        SELECT o.id,o.status,o.payment_status,o.total_cents,
          (o.created_at AT TIME ZONE 'Asia/Kolkata')::date AS day,
          EXTRACT(HOUR FROM o.created_at AT TIME ZONE 'Asia/Kolkata')::int AS hour
        FROM orders o CROSS JOIN bounds b
        WHERE o.restaurant_id=$1 AND o.delivery_confirmation_required
          AND o.created_at >= ((b.today - ($2::int-1))::timestamp AT TIME ZONE 'Asia/Kolkata')
          AND o.created_at <= b.observed_at
      ), fulfilled AS MATERIALIZED (
        SELECT * FROM cohort WHERE status='DELIVERED' AND payment_status='SUCCEEDED'
      ), item_totals AS (
        SELECT i.menu_item_id,i.item_name AS name,SUM(i.quantity)::bigint AS quantity,
          SUM(i.quantity::bigint*i.unit_price_cents)::bigint AS revenue_cents,
          SUM(i.quantity::bigint*(COALESCE(i.base_unit_price_cents,i.unit_price_cents)-i.unit_price_cents))::bigint AS discount_cents
        FROM fulfilled f JOIN order_items i ON i.order_id=f.id
        GROUP BY i.menu_item_id,i.item_name
      ), ranked AS (
        SELECT * FROM item_totals ORDER BY CASE WHEN $3::text='revenue' THEN revenue_cents ELSE quantity END DESC,quantity DESC,revenue_cents DESC,menu_item_id,name LIMIT 10
      ), order_totals AS (
        SELECT count(*) AS placed_orders,count(*) FILTER (WHERE status='CANCELLED') AS cancelled_orders
        FROM cohort
      ), sales AS (
        SELECT count(*) AS completed_orders,COALESCE(sum(total_cents),0)::bigint AS revenue_cents,
          round(avg(total_cents))::bigint AS average_order_cents FROM fulfilled
      ), daily_counts AS (
        SELECT day,count(*) AS placed_orders FROM cohort GROUP BY day
      ), daily_sales AS (
        SELECT day,count(*) AS completed_orders,sum(total_cents)::bigint AS revenue_cents FROM fulfilled GROUP BY day
      ), daily AS (
        SELECT b.today- offsets.n AS date,COALESCE(dc.placed_orders,0) AS placed_orders,
          COALESCE(ds.completed_orders,0) AS completed_orders,COALESCE(ds.revenue_cents,0) AS revenue_cents
        FROM bounds b CROSS JOIN generate_series(0,$2::int-1) AS offsets(n)
        LEFT JOIN daily_counts dc ON dc.day=b.today-offsets.n
        LEFT JOIN daily_sales ds ON ds.day=b.today-offsets.n
      ), hour_counts AS (
        SELECT hour,count(*) AS placed_orders FROM cohort GROUP BY hour
      ), hourly AS (
        SELECT hours.hour,COALESCE(h.placed_orders,0) AS placed_orders
        FROM generate_series(0,23) AS hours(hour) LEFT JOIN hour_counts h USING(hour)
      )
      SELECT json_build_object(
        'period_days',$2::int,'timezone','Asia/Kolkata','start_date',b.today-($2::int-1),'end_date',b.today,
        'observed_at',b.observed_at,
        'summary',json_build_object('placed_orders',ot.placed_orders,'cancelled_orders',ot.cancelled_orders,
          'completed_orders',s.completed_orders,'revenue_cents',s.revenue_cents,'average_order_cents',s.average_order_cents,
          'discount_cents',COALESCE((SELECT sum(discount_cents)::bigint FROM item_totals),0)),
        'daily',(SELECT json_agg(d ORDER BY d.date) FROM daily d),
        'hourly',(SELECT json_agg(h ORDER BY h.hour) FROM hourly h),
        'top_items',COALESCE((SELECT json_agg(r ORDER BY CASE WHEN $3::text='revenue' THEN r.revenue_cents ELSE r.quantity END DESC,r.quantity DESC,r.revenue_cents DESC,r.menu_item_id,r.name) FROM ranked r),'[]'::json)
      ) AS analytics FROM bounds b CROSS JOIN order_totals ot CROSS JOIN sales s`,
    [restaurantId, days, rankBy],
  );
  return row.analytics;
}
