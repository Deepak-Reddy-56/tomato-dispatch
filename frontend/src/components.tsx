import { useState, type ReactNode, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "./auth";
import {
  json,
  money,
  short,
  titleCase,
  type Order,
  type OrderPage,
} from "./api";
export function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark">t</span>
      <span>
        <b>
          tomato<span className="accent">.</span>
        </b>
        <small>LIVE DELIVERY</small>
      </span>
    </div>
  );
}
export function Panel({
  title,
  subtitle,
  children,
  className = "",
  id,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section id={id} className={"panel " + className}>
      <header>
        <h2>{title}</h2>
        {subtitle && <p>{subtitle}</p>}
      </header>
      {children}
    </section>
  );
}
export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}
export function ErrorText({ error }: { error: unknown }) {
  return error ? (
    <p className="error" role="alert">
      {error instanceof Error ? error.message : "Request failed"}
    </p>
  ) : null;
}
export function Badge({ status }: { status: string }) {
  return (
    <span
      className={
        "badge " +
        (["DELIVERED", "SUCCEEDED"].includes(status)
          ? "green"
          : ["CANCELLED", "FAILED"].includes(status)
            ? "red"
            : "amber")
      }
    >
      {titleCase(status)}
    </span>
  );
}
export function Metric({
  label,
  value,
  detail,
}: {
  label: string;
  value: number | string;
  detail?: string;
}) {
  return (
    <div className="metric">
      <span>{label}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}
export function useAction<T>(
  task: (value: T) => Promise<unknown>,
  keys: string[][] = [["orders"]],
) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: task,
    onSuccess: async () => {
      await Promise.all(
        keys.map((queryKey) => client.invalidateQueries({ queryKey })),
      );
    },
  });
}
export function OrderList({
  action,
  onSelect,
}: {
  action?: (o: Order) => ReactNode;
  onSelect?: (o: Order) => void;
}) {
  const { api, account } = useAuth();
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors.at(-1);
  const result = useQuery({
    queryKey: ["orders", account?.id, cursor],
    queryFn: () =>
      api<OrderPage>(
        "/api/portal/orders?limit=20" + (cursor ? "&after=" + cursor : ""),
      ),
    refetchInterval: 5000,
  });
  if (result.isPending) return <Empty>Loading orders…</Empty>;
  if (result.isError) return <ErrorText error={result.error} />;
  return (
    <>
      <div className="order-list">
        {result.data.orders.length === 0 && (
          <Empty>No orders on this page.</Empty>
        )}
        {result.data.orders.map((o) => (
          <article className="order-row" key={o.id}>
            <div>
              <strong>{o.restaurant_name}</strong>
              <small>
                {short(o.id)} · {new Date(o.created_at).toLocaleString()}
              </small>
            </div>
            <div>
              <Badge status={o.status} />
              <small>Payment: {titleCase(o.payment_status)}</small>
            </div>
            <strong className="amount">{money(o.total)}</strong>
            <div className="row-actions">
              {onSelect && (
                <button className="secondary" onClick={() => onSelect(o)}>
                  Open
                </button>
              )}
              {action?.(o)}
            </div>
          </article>
        ))}
      </div>
      <div className="pager">
        <button
          className="secondary"
          disabled={cursors.length === 1}
          onClick={() => setCursors((previous) => previous.slice(0, -1))}
        >
          Previous
        </button>
        <span>Page {cursors.length}</span>
        <button
          className="secondary"
          disabled={!result.data.next}
          onClick={() =>
            setCursors((previous) => [...previous, result.data.next])
          }
        >
          Next
        </button>
      </div>
    </>
  );
}
export function StatusAction({
  order,
  status,
  label,
}: {
  order: Order;
  status: string;
  label: string;
}) {
  const { api } = useAuth();
  const mutation = useAction(() =>
    api("/api/orders/" + order.id + "/status", json({ status })),
  );
  return (
    <div>
      <button
        disabled={mutation.isPending}
        onClick={() => mutation.mutate(undefined)}
      >
        {mutation.isPending ? "Working…" : label}
      </button>
      <ErrorText error={mutation.error} />
    </div>
  );
}
export function LocationForm({
  onSave,
  label,
}: {
  onSave: (value: { latitude: number; longitude: number }) => Promise<unknown>;
  label: string;
}) {
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [geoError, setGeoError] = useState("");
  const mutation = useAction(onSave, [["restaurants"]]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    mutation.mutate({ latitude: Number(lat), longitude: Number(lng) });
  };
  return (
    <form onSubmit={submit} className="form">
      <div className="two">
        <label>
          Latitude
          <input
            type="number"
            step="any"
            min="-85.05112878"
            max="85.05112878"
            value={lat}
            onChange={(event) => setLat(event.target.value)}
            required
          />
        </label>
        <label>
          Longitude
          <input
            type="number"
            step="any"
            min="-180"
            max="180"
            value={lng}
            onChange={(event) => setLng(event.target.value)}
            required
          />
        </label>
      </div>
      <div className="buttons">
        <button
          type="button"
          className="secondary"
          onClick={() =>
            navigator.geolocation
              ? navigator.geolocation.getCurrentPosition(
                  (position) => {
                    setLat(String(position.coords.latitude));
                    setLng(String(position.coords.longitude));
                    setGeoError("");
                  },
                  () =>
                    setGeoError(
                      "Location permission unavailable. Enter coordinates manually.",
                    ),
                  { timeout: 10000 },
                )
              : setGeoError("Geolocation unavailable.")
          }
        >
          Use my location
        </button>
        <button disabled={mutation.isPending}>{label}</button>
      </div>
      <ErrorText error={geoError} />
      <ErrorText error={mutation.error} />
      {mutation.isSuccess && (
        <p className="success" role="status">
          Saved.
        </p>
      )}
    </form>
  );
}
