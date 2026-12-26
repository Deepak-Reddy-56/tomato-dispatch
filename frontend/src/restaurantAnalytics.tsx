import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { money, type Analytics } from "./api";
import { useAuth } from "./auth";
import { Empty, ErrorText, Metric, Panel } from "./components";

type Bar = { key: string; label: string; value: number; text: string };
function Bars({ data, label }: { data: Bar[]; label: string }) {
  const maximum = Math.max(1, ...data.map(row => row.value));
  return <div className="analytics-bars" aria-label={label}>
    {data.map(row => <div className="analytics-bar" key={row.key}>
      <div className="distribution-label"><span>{row.label}</span><strong>{row.text}</strong></div>
      <meter value={row.value} min={0} max={maximum} aria-label={row.label + ": " + row.text} />
    </div>)}
  </div>;
}
// Actual values from the bounded analytics endpoint. The SVG visual is paired
// with accessible exact values under an expandable table.
function SalesChart({ data }: { data: Analytics["daily"] }) {
  const max = Math.max(1, ...data.map(row => row.revenue_cents));
  const slot = 480 / Math.max(1, data.length);
  return <>
    <svg className="sales-chart" viewBox="0 0 500 190" role="img" aria-label="Completed sales by order placement date">
      {[30,70,110,150].map(y => <line key={y} x1="10" x2="490" y1={y} y2={y} stroke="#ded9cf" strokeDasharray="3 4"/>)}
      {data.map((row,index) => {
        const h = row.revenue_cents / max * 120;
        return <g key={row.date}>
          <rect x={10 + index * slot + slot * .18} y={150-h} width={slot*.64} height={h} rx="3" fill="#276349"><title>{row.date}: {money(row.revenue_cents)}</title></rect>
          {(index === 0 || index === data.length-1 || data.length <= 7 || index % 7 === 0) &&
            <text x={10 + (index+.5)*slot} y="173" textAnchor="middle" fill="#625d54" fontSize="10">{row.date.slice(5)}</text>}
        </g>;
      })}
    </svg>
    <details className="chart-values"><summary>Daily sales values</summary>
      <table><thead><tr><th scope="col">Date</th><th scope="col">Delivered</th><th scope="col">Sales</th></tr></thead>
        <tbody>{data.map(row=><tr key={row.date}><th scope="row">{row.date}</th><td>{row.completed_orders}</td><td>{money(row.revenue_cents)}</td></tr>)}</tbody>
      </table>
    </details>
  </>;
}
const hourLabel = (hour: number) => String(hour).padStart(2,"0") + ":00";
export function RestaurantAnalytics() {
  const { api, account } = useAuth();
  const [days, setDays] = useState<7|30>(7);
  const query = useQuery({
    queryKey: ["restaurant-analytics", account!.id, days],
    queryFn: () => api<Analytics>("/api/portal/restaurant/analytics?days=" + days),
    refetchInterval: 15000,
  });
  const data = query.data;
  const peak = data ? [...data.hourly].sort((a,b) => b.placed_orders-a.placed_orders || a.hour-b.hour)[0] : null;
  return <Panel title="Sales performance" id="analytics" subtitle="Your kitchen only. Sales reflect paid, delivered orders.">
    <div className="buttons">
      {([7,30] as const).map(value => <button key={value} className={days === value ? "primary" : "secondary"}
        aria-pressed={days === value} onClick={() => setDays(value)}>Last {value} days</button>)}
    </div>
    <ErrorText error={query.error}/>
    {query.isPending && <Empty>Loading your sales…</Empty>}
    {data && <>
      <div className="analytics-period">{data.start_date} — {data.end_date} · India time · includes today so far</div>
      <div className="metrics four">
        <Metric label="Completed sales" value={money(data.summary.revenue_cents)}/>
        <Metric label="Orders placed" value={data.summary.placed_orders} detail={data.summary.cancelled_orders + " cancelled"}/>
        <Metric label="Delivered orders" value={data.summary.completed_orders}/>
        <Metric label="Average sale" value={data.summary.average_order_cents === null ? "—" : money(data.summary.average_order_cents)}/>
      </div>
      <p className="muted">Discounts on completed orders: <strong>{money(data.summary.discount_cents)}</strong></p>
      {data.summary.placed_orders === 0 && <Empty>No orders in this period yet. Your sales will appear here after your first completed delivery.</Empty>}
      <div className="split analytics-charts">
        <section className="analytics-section">
          <h3>Daily sales</h3>
          <SalesChart data={data.daily}/>
        </section>
        <section className="analytics-section">
          <h3>Ordering hours</h3>
          {peak && peak.placed_orders > 0 ? <>
            <p>Peak: <strong>{hourLabel(peak.hour)}–{hourLabel((peak.hour+1)%24)}</strong> · {peak.placed_orders} {peak.placed_orders === 1 ? "order" : "orders"}</p>
            <Bars label="Peak ordering hours" data={data.hourly.filter(row => row.placed_orders > 0).map(row => ({
              key: String(row.hour), label: hourLabel(row.hour), value: row.placed_orders, text: String(row.placed_orders),
            }))}/>
          </> : <Empty>No ordering activity yet.</Empty>}
        </section>
      </div>
      <section className="analytics-section">
        <h3>Best-selling items</h3>
        {data.top_items.length ? <ol className="sales-items">{data.top_items.map(item =>
          <li key={item.menu_item_id+":"+item.name}>
            <div><strong>{item.name}</strong><small>{item.quantity} {item.quantity === 1 ? "unit" : "units"} sold</small></div>
            <strong>{money(item.revenue_cents)}</strong>
          </li>)}</ol> : <Empty>No paid, delivered items in this period.</Empty>}
      </section>
    </>}
  </Panel>;
}
