import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { json, titleCase } from "./api";
import { useAuth } from "./auth";
import { Empty, ErrorText, Metric, OrderList, Panel, useAction } from "./components";

type Count = { count: number };
type Summary = {
  accounts: ({ role: string } & Count)[];
  orders: ({ status: string } & Count)[];
};
type Application = { id: string; display_name: string; email: string };

export function Admin({ section }: { section: string }) {
  const { api } = useAuth();
  const config = useQuery({
    queryKey: ["admin-portal-config"],
    queryFn: () => api<{ live_demo: boolean }>("/api/portal/config"),
  });
  const summary = useQuery({
    queryKey: ["admin-summary"],
    queryFn: () => api<Summary>("/api/portal/admin/summary"),
    refetchInterval: 10000,
  });
  const [cursor, setCursor] = useState<string | null>(null);
  const applications = useQuery({
    queryKey: ["restaurant-applications", cursor],
    queryFn: () => api<{ accounts: Application[]; next: string | null }>("/api/accounts/pending" + (cursor ? "?after=" + cursor : "")),
    refetchInterval: 10000,
  });
  const approve = useAction((id: string) => api("/api/accounts/" + id + "/approve", json({})), [["restaurant-applications"], ["admin-summary"]]);
  const counts = summary.data?.accounts;
  const orders = summary.data?.orders;
  const total = orders?.reduce((sum, row) => sum + row.count, 0);
  return <>
    {section === "overview" && <><ErrorText error={summary.error} />
    <div className="metrics four" id="overview">
      <Metric label="Customers" value={counts ? (counts.find(c => c.role === "customer")?.count ?? 0) : "—"} />
      <Metric label="Restaurants" value={counts ? (counts.find(c => c.role === "restaurant")?.count ?? 0) : "—"} detail="Includes pending applications" />
      <Metric label="Riders" value={counts ? (counts.find(c => c.role === "rider")?.count ?? 0) : "—"} />
      <Metric label="Delivered orders" value={orders ? (orders.find(o => o.status === "DELIVERED")?.count ?? 0) : "—"} />
    </div>
    </>}
    {section === "applications" && <Panel title="Restaurant applications" subtitle="Approve partners before they can access their kitchen." id="applications">
        <ErrorText error={applications.error} />
        <ErrorText error={approve.error} />
        {applications.isPending ? <Empty>Loading applications…</Empty> :
          applications.data?.accounts.length === 0 ? <Empty>No pending restaurant applications on this page.</Empty> :
          applications.data?.accounts.map(item => <article className="application-row" key={item.id}>
            <div><strong>{item.display_name}</strong><small>{item.email}</small></div>
            <button disabled={approve.isPending} onClick={() => approve.mutate(item.id)}>Approve</button>
          </article>)}
        {approve.isSuccess && <p className="success" role="status">Restaurant approved.</p>}
        {(cursor || applications.data?.next) && <div className="buttons">
          <button className="secondary" disabled={!cursor} onClick={() => setCursor(null)}>First page</button>
          <button className="secondary" disabled={!applications.data?.next} onClick={() => setCursor(applications.data!.next)}>Next page</button>
        </div>}
      </Panel>}
      {section === "overview" && config.data?.live_demo && <Panel title="Live dispatch demo" subtitle="Run a synthetic delivery scenario using the live backend.">
      <a className="demo-launch" href="/live-demo">Open live demo →</a>
    </Panel>}
    {section === "overview" && <Panel title="Order distribution" subtitle="Application orders, excluding synthetic evaluation actors">
        {!orders ? <Empty>Loading counts…</Empty> : !orders.length ? <Empty>No application orders yet.</Empty> :
          <div className="distribution">{orders.map(row => <div key={row.status}>
            <div className="distribution-label"><span>{titleCase(row.status)}</span><strong>{row.count}</strong></div>
            <progress aria-label={titleCase(row.status)} value={row.count} max={total || 1} />
          </div>)}</div>}
      </Panel>}
    {section === "orders" && <Panel title="Application orders" id="orders" subtitle="Read-only operational view of real application accounts"><OrderList /></Panel>}
  </>;
}
