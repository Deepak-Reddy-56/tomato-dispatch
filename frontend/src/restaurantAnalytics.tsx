import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { money, type Analytics } from "./api";
import { useAuth } from "./auth";
import { Empty, ErrorText, Metric, PageHead } from "./components";

type Column = { key: string; label: string; value: number; text: string; tick?: boolean };
/** Single-series column chart. The summary label and the table carry exact values. */
function ColumnChart({ data, label, peak }: { data: Column[]; label: string; peak: string }) {
  const maximum = Math.max(1, ...data.map(row => row.value));
  return <div className="column-chart" role="img" aria-label={label + ". Highest: " + peak}>
    <span className="chart-max">{peak}</span>
    <div className="columns">{data.map(row => <div className="column" key={row.key} title={row.label + ": " + row.text}>
      <span className="column-track"><i style={{ height: (row.value / maximum) * 100 + "%" }}/></span>
      <small>{row.tick ? row.label : ""}</small>
    </div>)}</div>
  </div>;
}
const dayLabel = (date: string) => new Date(date + "T00:00:00Z").toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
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
  const bestDay = data ? Math.max(0, ...data.daily.map(row => row.revenue_cents)) : 0;
  const count = (value: number, one: string) => value + " " + (value === 1 ? one : one + "s");
  return <section className="page-section" id="analytics">
    <PageHead title="Sales analytics" subtitle={data ? dayLabel(data.start_date) + " to " + dayLabel(data.end_date) + ", India time, including today so far" : undefined}>
      <div className="segmented" role="group" aria-label="Period">
        {([7,30] as const).map(value => <button key={value} type="button"
          aria-pressed={days === value} onClick={() => setDays(value)}>Last {value} days</button>)}
      </div>
    </PageHead>
    <ErrorText error={query.error}/>
    {query.isPending && <Empty>Loading your sales…</Empty>}
    {data && <>
      <div className="metrics four lead">
        <Metric label="Completed sales" value={money(data.summary.revenue_cents)} detail={money(data.summary.discount_cents) + " given in discounts"}/>
        <Metric label="Average sale" value={data.summary.average_order_cents === null ? "—" : money(data.summary.average_order_cents)} detail="Per delivered order"/>
        <Metric label="Orders placed" value={data.summary.placed_orders} detail={data.summary.cancelled_orders + " cancelled"}/>
        <Metric label="Delivered orders" value={data.summary.completed_orders} detail="Paid and delivered"/>
      </div>
      {data.summary.placed_orders === 0 ? <Empty>No orders in this period yet. Your sales will appear here after your first completed delivery.</Empty> : <>
      <div className="chart-pair">
        <section className="panel">
          <h2>Daily sales</h2>
          <ColumnChart label="Completed sales by order placement date" peak={money(bestDay)}
            data={data.daily.map((row, index) => ({ key: row.date, label: dayLabel(row.date), value: row.revenue_cents, text: money(row.revenue_cents),
              tick: data.daily.length <= 7 || index % 7 === 0 }))}/>
          <details className="chart-values"><summary>Daily sales values</summary>
            <table><thead><tr><th scope="col">Date</th><th scope="col">Delivered</th><th scope="col">Sales</th></tr></thead>
              <tbody>{data.daily.map(row=><tr key={row.date}><th scope="row">{dayLabel(row.date)}</th><td>{row.completed_orders}</td><td>{money(row.revenue_cents)}</td></tr>)}</tbody>
            </table>
          </details>
        </section>
        <section className="panel">
          <h2>Ordering hours</h2>
          {peak && peak.placed_orders > 0 ? <>
            <ColumnChart label="Orders placed by hour" peak={count(peak.placed_orders, "order") + " at " + hourLabel(peak.hour)}
              data={Array.from({ length: 24 }, (_, hour) => {
                const placed = data.hourly.find(row => row.hour === hour)?.placed_orders ?? 0;
                return { key: String(hour), label: hourLabel(hour), value: placed, text: count(placed, "order"), tick: hour % 6 === 0 };
              })}/>
            <details className="chart-values"><summary>Hourly order counts</summary>
              <table><thead><tr><th scope="col">Hour</th><th scope="col">Orders</th></tr></thead>
                <tbody>{data.hourly.filter(row => row.placed_orders > 0).map(row => <tr key={row.hour}><th scope="row">{hourLabel(row.hour)}</th><td>{row.placed_orders}</td></tr>)}</tbody>
              </table>
            </details>
          </> : <Empty>No ordering activity yet.</Empty>}
        </section>
      </div>
      <section className="page-section">
        <h2>Best-selling items</h2>
        {data.top_items.length ? <table className="data-table">
          <thead><tr><th scope="col">Dish</th><th scope="col">Units sold</th><th scope="col">Sales</th></tr></thead>
          <tbody>{data.top_items.map(item => <tr key={item.menu_item_id+":"+item.name}>
            <th scope="row">{item.name}</th><td>{item.quantity}</td><td>{money(item.revenue_cents)}</td>
          </tr>)}</tbody></table> : <Empty>No paid, delivered items in this period.</Empty>}
      </section></>}
    </>}
  </section>;
}
