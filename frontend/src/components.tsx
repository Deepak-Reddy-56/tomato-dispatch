import { useRef, useState, type ReactNode, type FormEvent } from "react";
import { NavIcon } from "./navigation";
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
      </span>
    </div>
  );
}
/** Top of a routed page: one h1, optional context and page-level controls. */
export function PageHead({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return <header className="page-head">
    <div><h1>{title}</h1>{subtitle && <p>{subtitle}</p>}</div>
    {children && <div className="page-actions">{children}</div>}
  </header>;
}
export type ViewProps = { section: string; onBadge: (id: string, count: number) => void };

export function Stepper({ name, quantity, onChange, disabled = false, addLabel = "Add ", removeLabel = "Remove " }: {
  name: string; quantity: number; onChange: (step: 1 | -1) => void; disabled?: boolean; addLabel?: string; removeLabel?: string;
}) {
  const add = useRef<HTMLButtonElement>(null);
  // The add button stays mounted so keyboard focus survives the first tap.
  return <div className={"stepper" + (quantity ? "" : " is-empty")}>
    {quantity > 0 && <button type="button" aria-label={removeLabel + name}
      onClick={() => { if (quantity === 1) add.current?.focus({ preventScroll: true }); onChange(-1); }}><NavIcon name="minus" size={16}/></button>}
    {quantity > 0 && <span aria-live="polite">{quantity}</span>}
    <button key="add" ref={add} type="button" aria-label={addLabel + name} disabled={disabled} onClick={() => onChange(1)}>
      {quantity ? <NavIcon name="plus" size={16}/> : "Add"}</button>
  </div>;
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
const paymentLabel = (status: string) =>
  ({ SUCCEEDED: "Paid", PENDING: "Payment pending", FAILED: "Payment failed" })[status] ?? "Payment: " + titleCase(status);
const placedAt = (value: string) =>
  new Date(value).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

function OrderRow({ order, actions }: { order: Order; actions: ReactNode }) {
  return <article className="order-row">
    <div className="order-who">
      <strong>{order.restaurant_name}</strong>
      <small>{short(order.id)} · {placedAt(order.created_at)}</small>
    </div>
    <div className="order-state">
      <Badge status={order.status} />
      <small>{paymentLabel(order.payment_status)}</small>
    </div>
    <strong className="amount">{money(order.total)}</strong>
    <div className="row-actions">{actions}</div>
  </article>;
}
function OrderTicket({ order, actions }: { order: Order; actions: ReactNode }) {
  return <article className="ticket">
    <div className="ticket-top"><strong>{short(order.id)}</strong><span className="amount">{money(order.total)}</span></div>
    <small>{placedAt(order.created_at)} · {paymentLabel(order.payment_status)}</small>
    <div className="row-actions">{actions}</div>
  </article>;
}
/** Kitchen board lanes. Orders matching no lane stay in the list below it. */
export type Lane = { title: string; empty: string; match: (order: Order) => boolean };

export function OrderList({
  action,
  onSelect,
  lanes,
  empty = "No orders on this page.",
}: {
  action?: (o: Order) => ReactNode;
  onSelect?: (o: Order) => void;
  lanes?: Lane[];
  empty?: string;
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
  const { orders, next } = result.data;
  const actions = (o: Order) => <>
    {onSelect && <button className="secondary" onClick={() => onSelect(o)}>Open</button>}
    {action?.(o)}
  </>;
  const rest = lanes ? orders.filter(o => !lanes.some(lane => lane.match(o))) : orders;
  return (
    <>
      {lanes && <div className="board">
        {lanes.map(lane => {
          const matching = orders.filter(lane.match);
          return <section className="lane" key={lane.title} aria-label={lane.title}>
            <header><h2>{lane.title}</h2><span className={"lane-count" + (matching.length ? " active" : "")}>{matching.length}</span></header>
            {matching.length ? matching.map(o => <OrderTicket key={o.id} order={o} actions={actions(o)}/>) : <p className="lane-empty">{lane.empty}</p>}
          </section>;
        })}
      </div>}
      {(!lanes || rest.length > 0) && <section className="order-list">
        {lanes && <h2>Other orders</h2>}
        {rest.length === 0 && <Empty>{empty}</Empty>}
        {rest.map(o => <OrderRow key={o.id} order={o} actions={actions(o)}/>)}
      </section>}
      {(cursors.length > 1 || next) && <div className="pager">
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
          disabled={!next}
          onClick={() => setCursors((previous) => [...previous, next])}
        >
          Next
        </button>
      </div>}
    </>
  );
}
export function StatusAction({
  order,
  status,
  label,
  className,
}: {
  order: Order;
  status: string;
  label: string;
  className?: string;
}) {
  const { api } = useAuth();
  const mutation = useAction(() =>
    api("/api/orders/" + order.id + "/status", json({ status })),
  );
  return (
    <div>
      <button
        className={className}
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
          <NavIcon name="locate" size={17}/>Use my location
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
