import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "./auth";
import { money, short, titleCase } from "./api";
import { Empty, ErrorText } from "./components";
import { NavIcon } from "./navigation";
type Receipt = {
  id: string; created_at: string; total: number; status: string; restaurant_name: string;
  items: { name: string; quantity: number; unit_price_cents: number; base_unit_price_cents: number | null }[] | null;
};
export function ReceiptPrinter({ id }: { id: string }) {
  const { api } = useAuth();
  const query = useQuery({ queryKey: ["receipt", id], queryFn: () => api<Receipt>("/api/portal/orders/" + id + "/receipt") });
  const receipt = query.data;
  const items = receipt?.items ?? [];
  const savingsKnown = items.length > 0 && items.every(i => i.base_unit_price_cents !== null);
  const savings = items.reduce((sum,i) => sum + ((i.base_unit_price_cents ?? i.unit_price_cents) - i.unit_price_cents) * i.quantity, 0);
  return <section className="receipt-page">
    <div className="receipt-controls"><Link className="back-link" to="/customer/orders"><NavIcon name="back" size={18}/>Your orders</Link>
      <button disabled={!receipt} onClick={() => window.print()}><NavIcon name="print" size={17}/>Print / save PDF</button></div>
    <ErrorText error={query.error}/>{query.isPending && <Empty>Preparing your receipt…</Empty>}
    {receipt && <div className="receipt-machine">
      <div className="printer-slot" aria-hidden="true"/>
      <div className="receipt-feed"><article className="receipt-paper" aria-label="Payment receipt">
        <header><div className="receipt-logo">tomato.</div><h1>Payment receipt</h1><p>{receipt.restaurant_name}</p></header>
        <dl className="receipt-meta"><div><dt>Order</dt><dd>{short(receipt.id)}</dd></div>
          <div><dt>Placed</dt><dd>{new Date(receipt.created_at).toLocaleString("en-IN", {timeZone:"Asia/Kolkata"})} IST</dd></div>
          <div><dt>Order status</dt><dd>{titleCase(receipt.status)}</dd></div></dl>
        <div className="receipt-items">
          {items.map((item,index) => <div key={index}><span>{item.name}<small>{item.quantity} × {money(item.unit_price_cents)}</small></span><strong>{money(item.quantity * item.unit_price_cents)}</strong></div>)}
        </div>
        {savingsKnown && savings > 0 && <div className="receipt-total"><span>You saved</span><strong>{money(savings)}</strong></div>}
        <div className="receipt-total paid-total"><span>Paid total</span><strong>{money(receipt.total)}</strong></div>
        <footer>Payment confirmed · {receipt.id}</footer>
      </article></div>
    </div>}
  </section>;
}
