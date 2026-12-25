import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { json, titleCase } from "./api";
import { useAuth } from "./auth";
import {
  Empty,
  ErrorText,
  Metric,
  OrderList,
  Panel,
  useAction,
} from "./components";
type Count = { count: number };
type Summary = {
  accounts: ({ role: string } & Count)[];
  orders: ({ status: string } & Count)[];
};
export function Admin() {
  const { api } = useAuth();
  const summary = useQuery({
    queryKey: ["admin-summary"],
    queryFn: () => api<Summary>("/api/portal/admin/summary"),
    refetchInterval: 10000,
  });
  const [role, setRole] = useState("restaurant"),
    [notice, setNotice] = useState(""),
    [enrollment, setEnrollment] = useState("");
  const create = useAction(
    async (input: object) => {
      setEnrollment("");
      setNotice("");
      const result = await api<{ display_name: string; role: string; enrollment_code: string }>(
        "/api/accounts",
        json(input),
      );
      setEnrollment(result.enrollment_code);
      setNotice(
        result.display_name + " was provisioned as " + result.role + ".",
      );
    },
    [["admin-summary"]],
  );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    const input = {
      ...values,
      ...(role === "rider" ? { capacity: Number(values.capacity) } : {}),
    };
    create.mutate(input, { onSuccess: () => form.reset() });
  }
  const counts = summary.data?.accounts;
  const orders = summary.data?.orders;
  const total = orders?.reduce((sum, row) => sum + row.count, 0);
  return (
    <>
      <ErrorText error={summary.error} />
      <div className="metrics four">
        <Metric
          label="Customer accounts"
          value={
            counts
              ? (counts.find((c) => c.role === "customer")?.count ?? 0)
              : "—"
          }
        />
        <Metric
          label="Restaurants"
          value={
            counts
              ? (counts.find((c) => c.role === "restaurant")?.count ?? 0)
              : "—"
          }
        />
        <Metric
          label="Rider accounts"
          value={
            counts ? (counts.find((c) => c.role === "rider")?.count ?? 0) : "—"
          }
        />
        <Metric
          label="Delivered orders"
          value={
            orders
              ? (orders.find((o) => o.status === "DELIVERED")?.count ?? 0)
              : "—"
          }
        />
      </div>
      <div className="split">
        <Panel
          title="Order distribution"
          subtitle="Real application accounts only; excludes synthetic evaluation actors"
        >
          {!orders ? (
            <Empty>Loading counts…</Empty>
          ) : !orders.length ? (
            <Empty>No application orders yet.</Empty>
          ) : (
            <div className="distribution">
              {orders.map((row) => (
                <div key={row.status}>
                  <div className="distribution-label">
                    <span>{titleCase(row.status)}</span>
                    <strong>{row.count}</strong>
                  </div>
                  <progress value={row.count} max={total || 1} />
                </div>
              ))}
            </div>
          )}
        </Panel>
        <Panel
          title="Onboard partner"
          subtitle="Create approved restaurant or rider accounts"
        >
          <form className="form" onSubmit={submit}>
            <label>
              Account type
              <select
                name="role"
                value={role}
                onChange={(event) => setRole(event.target.value)}
              >
                <option value="restaurant">Restaurant</option>
                <option value="rider">Rider</option>
              </select>
            </label>
            <label>
              Display name
              <input name="display_name" maxLength={100} required />
            </label>
            <label>
              Email
              <input type="email" name="email" maxLength={254} required />
            </label>
            <label>
              Initial password
              <input
                name="password"
                type="password"
                minLength={12}
                maxLength={128}
                autoComplete="new-password"
                required
              />
            </label>
            {role === "rider" && (
              <label>
                Capacity
                <input
                  name="capacity"
                  type="number"
                  min="1"
                  max="2"
                  defaultValue="2"
                  required
                />
              </label>
            )}
            <button disabled={create.isPending}>Provision {role}</button>
            <ErrorText error={create.error} />
            {notice && (
              <p className="success" role="status">
                {notice}
              </p>
            )}
          </form>
          {enrollment && <div className="form">
            <label>One-time enrollment code<input readOnly value={enrollment} aria-label="One-time enrollment code" /></label>
            <p className="muted small">Share privately, separately from the initial password. Expires in 30 minutes.</p>
            <button className="link" onClick={() => setEnrollment("")}>Hide code</button>
          </div>}
        </Panel>
      </div>
      <Panel
        title="Application orders"
        subtitle="Read-only operational view of real application accounts"
      >
        <OrderList />
      </Panel>
    </>
  );
}
