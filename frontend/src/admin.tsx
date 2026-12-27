import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { json, titleCase } from "./api";
import { useAuth } from "./auth";
import { NavIcon } from "./navigation";
import { Empty, ErrorText, Metric, OrderList, PageHead, useAction, type ViewProps } from "./components";

type Count = { count: number };
type Summary = {
  accounts: ({ role: string } & Count)[];
  orders: ({ status: string } & Count)[];
};
type Application = { id: string; display_name: string; email: string };

export function Admin({ section, onBadge }: ViewProps) {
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
  const waiting = applications.data?.accounts.length ?? 0;
  // The badge describes the first page only; later pages do not reduce it.
  useEffect(() => { if (!cursor && applications.data) onBadge("applications", waiting); }, [cursor, applications.data, waiting, onBadge]);
  const accountCount = (role: string) => counts ? (counts.find(c => c.role === role)?.count ?? 0) : "—";
  return <>
    {section === "overview" && <>
      <PageHead title="Operations centre" subtitle="Accounts and orders across Tomato">
        {config.data?.live_demo && <a className="button-link demo-launch" href="/live-demo"><span>Open live demo</span><NavIcon name="next" size={18}/></a>}
      </PageHead>
      <ErrorText error={summary.error} />
      <div className="metrics four" id="overview">
        <Metric label="Customers" value={accountCount("customer")} />
        <Metric label="Restaurants" value={accountCount("restaurant")} detail="Includes pending applications" />
        <Metric label="Riders" value={accountCount("rider")} />
        <Metric label="Delivered orders" value={orders ? (orders.find(o => o.status === "DELIVERED")?.count ?? 0) : "—"} />
      </div>
      <section className="page-section">
        <header className="section-head"><h2>Orders by status</h2>{!!total && <span className="muted">{total} in total</span>}</header>
        {!orders ? <Empty>Loading counts…</Empty> : !orders.length ? <Empty>No application orders yet.</Empty> :
          <div className="distribution">{orders.map(row => <div className="distribution-row" key={row.status}>
            <span>{titleCase(row.status)}</span>
            <progress aria-label={titleCase(row.status)} value={row.count} max={total || 1} />
            <strong>{row.count}</strong>
          </div>)}</div>}
        <p className="fine-print">Synthetic evaluation orders are not counted.</p>
      </section>
    </>}
    {section === "applications" && <section className="page-section" id="applications">
      <PageHead title="Applications" subtitle="Restaurants cannot open their kitchen until you approve them."/>
      <ErrorText error={applications.error} />
      <ErrorText error={approve.error} />
      {approve.isSuccess && <p className="success" role="status">Restaurant approved.</p>}
      {applications.isPending ? <Empty>Loading applications…</Empty> :
        waiting === 0 ? <Empty>No pending restaurant applications on this page.</Empty> :
        <div className="rows">{applications.data?.accounts.map(item => <article className="application-row" key={item.id}>
          <div><strong>{item.display_name}</strong><small>{item.email}</small></div>
          <button disabled={approve.isPending} onClick={() => approve.mutate(item.id)}>Approve</button>
        </article>)}</div>}
      {(cursor || applications.data?.next) && <div className="buttons">
        <button className="secondary" disabled={!cursor} onClick={() => setCursor(null)}>First page</button>
        <button className="secondary" disabled={!applications.data?.next} onClick={() => setCursor(applications.data!.next)}>Next page</button>
      </div>}
    </section>}
    {section === "orders" && <section className="page-section" id="orders">
      <PageHead title="Orders" subtitle="Read-only view of orders from application accounts"/>
      <OrderList />
    </section>}
  </>;
}
