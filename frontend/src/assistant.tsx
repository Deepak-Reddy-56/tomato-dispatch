import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link, useLocation } from "react-router-dom";
import { json, money, short, type Item, type Order } from "./api";
import { useAuth } from "./auth";
import { ErrorText } from "./components";
import { NavIcon } from "./navigation";
import { MenuPrice } from "./menuPrice";
import { MenuPhoto } from "./menuPhoto";

type Chart = { title: string; unit: "paise" | "units" | "orders"; points: { label: string; value: number }[] };
type Candidate = {
  item_id: string; name: string; units_sold: number; base_price_cents: number;
  proposed_discount_percent: number; proposed_price_cents: number; savings_cents: number;
};
type Result = {
  answer: string; tool: string | null; mode: "local" | "model"; observed_at: string;
  order_id?: string; items?: (Item & { restaurant_id: string; restaurant_name: string })[];
  chart?: Chart; period_days?: number; candidates?: Candidate[];
  fulfilled_orders?: number; evidence?: "observed_low_volume" | "limited_history";
};
const examples = {
  customer: ["What are today's best deals?", "Find biryani under ₹200", "Where is my order?", "Why is my order late?"],
  restaurant: ["Show my sales this week", "Which items sell the most?", "Graph my last 30 days", "When are my busiest hours?", "Suggest a 10% discount"],
};
function DataChart({ chart }: { chart: Chart }) {
  const max = Math.max(1, ...chart.points.map(point => point.value));
  const valueText = (n: number) => chart.unit === "paise" ? money(n) : n + " " + chart.unit;
  return <section aria-label={chart.title} className="assistant-chart">
    <h3>{chart.title}</h3>
    {chart.points.length === 0 ? <p className="muted">No data for this period.</p> :
      chart.points.length <= 10 ? <div className="insight-bars">{chart.points.map((point,index)=><div key={index}>
        <div className="distribution-label"><span>{point.label}</span><strong>{valueText(point.value)}</strong></div>
        <meter value={point.value} min={0} max={max} aria-label={point.label + ": " + valueText(point.value)}/>
      </div>)}</div> : <>
        <svg className="sales-chart" viewBox="0 0 500 190" role="img" aria-label={chart.title + ". Maximum " + valueText(Math.max(...chart.points.map(p=>p.value)))}>
          {[30,70,110,150].map(y => <line key={y} x1="10" x2="490" y1={y} y2={y} stroke="#ded9cf" strokeDasharray="3 4"/>)}
          {chart.points.map((point,index)=>{
            const slot=480/chart.points.length, height=120*point.value/max;
            return <g key={index}><rect x={10+index*slot+slot*.18} y={150-height} width={slot*.64} height={height} rx="2" fill="#276349"><title>{point.label}: {valueText(point.value)}</title></rect>
              {(index===0 || index===chart.points.length-1 || index%7===0) && <text x={10+(index+.5)*slot} y="173" textAnchor="middle" fill="#625d54" fontSize="9">{point.label.length>5?point.label.slice(5):point.label}</text>}
            </g>;
          })}
        </svg>
        <details className="chart-values"><summary>View exact values</summary><table>
          <thead><tr><th scope="col">Period</th><th scope="col">Value</th></tr></thead>
          <tbody>{chart.points.map((point,index)=><tr key={index}><th scope="row">{point.label}</th><td>{valueText(point.value)}</td></tr>)}</tbody>
        </table></details>
      </>}
  </section>;
}

type AssistantProps = { role: "customer" | "restaurant"; order?: Order | null; clearOrder?: () => void };

/** One launcher per role workspace. Minimize without discarding the latest answer. */
export function FloatingAssistant({ aboveCart = false, ...props }: AssistantProps & { aboveCart?: boolean }) {
  const [open, setOpen] = useState(false);
  const [visited, setVisited] = useState(false);
  const { pathname, search } = useLocation();
  const panelId = useId();
  const titleId = useId();
  const launcher = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const restoreFocus = useRef(false);

  // A menu/promotion link should reveal the destination, not obscure it.
  useEffect(() => { setOpen(false); }, [pathname, search]);
  useEffect(() => {
    if (open) closeButton.current?.focus({ preventScroll: true });
    else if (restoreFocus.current) {
      restoreFocus.current = false;
      launcher.current?.focus({ preventScroll: true });
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // Submitting can temporarily disable the focused button, leaving focus on
    // the body. Escape still closes chat without stealing focus from other UI.
    function onEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const focused = document.activeElement;
      if (focused !== document.body && focused && !panel.current?.contains(focused)) return;
      event.preventDefault();
      restoreFocus.current = true;
      setOpen(false);
    }
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [open]);

  function close() {
    restoreFocus.current = true;
    setOpen(false);
  }

  return <>
    <button ref={launcher} type="button" className={"assistant-launcher" + (aboveCart ? " above-cart" : "")}
      hidden={open} aria-label="Open Tomato assistant" aria-expanded={open} aria-controls={panelId}
      title="Ask Tomato" onClick={() => { setVisited(true); setOpen(true); }}>
      <NavIcon name="support"/>
    </button>
    <section ref={panel} id={panelId} className="assistant-window" hidden={!open} role="dialog" aria-modal="false"
      aria-labelledby={titleId}>
      <header className="assistant-header">
        <h2 id={titleId}>{props.role === "customer" ? "Ask Tomato" : "Kitchen insights"}</h2>
        <button ref={closeButton} type="button" className="assistant-close" aria-label="Close Tomato assistant" onClick={close}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
        </button>
      </header>
      {visited && <Assistant {...props}/>}
    </section>
  </>;
}

function Assistant({ role, order, clearOrder }: AssistantProps) {
  const { api } = useAuth();
  const [question,setQuestion]=useState(""), [last,setLast]=useState("");
  const [budget,setBudget]=useState(""), [dish,setDish]=useState("");
  const bodyRef = useRef<HTMLDivElement>(null);
  const filtersRef = useRef<HTMLDetailsElement>(null);
  const query = useMutation({
    mutationFn: async (prompt: string) => {
      const body = {question:prompt, ...(role==="customer" ? {
        ...(order ? {order_id:order.id} : {}),
        ...(budget ? {budget_cents:Math.round(Number(budget)*100)} : {}),
        ...(dish.trim() ? {dish:dish.trim()} : {}),
      } : {})};
      return api<Result>("/api/portal/"+role+"/assistant", json(body));
    },
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!question.trim() || query.isPending) return;
    const prompt = question.trim();
    setLast(prompt);
    setQuestion("");
    if (filtersRef.current) filtersRef.current.open = false;
    query.mutate(prompt, { onError: () => setQuestion(current => current || prompt) });
  }
  const response = query.data;
  useEffect(() => { if (bodyRef.current) bodyRef.current.scrollTop = 0; }, [last, response, query.isPending]);
  return <>
    <div className="assistant-body" ref={bodyRef} tabIndex={0} aria-label="Assistant responses">
      {!last && <>
        <p className="muted">{role === "customer" ? "Find meals, deals or check your order." : "Explore your sales and preview discounts."}</p>
        <div className="assistant-examples" aria-label="Suggested questions">
          {examples[role].map(prompt => <button key={prompt} type="button" className="secondary"
            onClick={() => setQuestion(prompt)}>{prompt}</button>)}
        </div>
      </>}
      {last && <div className="assistant-answer" aria-live="polite">
        <div className="assistant-question">{last}</div>
        {query.isPending && <p role="status" className="muted">Checking live data…</p>}
        <ErrorText error={query.error}/>
        {response && !query.isPending && <div className="assistant-reply">
          <div className="assistant-meta"><strong>Tomato</strong><span className="badge green">{response.mode === "model" ? "Model-assisted" : "Local mode"}</span></div>
          <p>{response.answer}</p>
          {response.items && response.items.length > 0 && <div className="assistant-items">
            {response.items.map(item=><article className="assistant-item" key={item.id}>
              <MenuPhoto item={item}/><div><strong>{item.name}</strong><small>{item.restaurant_name}</small><MenuPrice item={item}/>
              <Link className="text-link" to={"/customer/menu?restaurant="+item.restaurant_id}>View menu</Link></div>
            </article>)}
          </div>}
          {response.chart && <DataChart chart={response.chart}/>}
          {response.candidates && response.candidates.length>0 && <div className="assistant-previews">
            <h3>Discount scenarios</h3>
            <p className="muted small">{response.fulfilled_orders} paid, delivered orders in the selected period.</p>
            {response.candidates.map(item=><article key={item.item_id}>
              <div><strong>{item.name}</strong><small>{item.units_sold} units sold</small></div>
              <div><del>{money(item.base_price_cents)}</del> <strong>{money(item.proposed_price_cents)}</strong><small>{item.proposed_discount_percent}% off · save {money(item.savings_cents)}</small></div>
            </article>)}
            <Link className="text-link" to="/restaurant/promotions">Review promotions</Link>
          </div>}
          <small className="muted">Checked {new Date(response.observed_at).toLocaleString("en-IN",{timeZone:"Asia/Kolkata",dateStyle:"medium",timeStyle:"short"})} IST{response.order_id ? " · Order "+short(response.order_id) : ""}</small>
        </div>}
      </div>}
    </div>
    <form className="form assistant-composer" onSubmit={submit}>
      {role === "customer" && order && <div className="assistant-selected"><small>Selected order {short(order.id)}</small><button type="button" className="secondary" onClick={clearOrder}>Clear</button></div>}
      {role === "customer" && <details className="chart-values" ref={filtersRef}>
        <summary>Optional meal filters</summary>
        <div className="assistant-filters">
          <label>Max price per item (₹)<input type="number" min="0.01" max="100000" step=".01" value={budget} onChange={e=>setBudget(e.target.value)}/></label>
          <label>Dish name<input maxLength={60} placeholder="e.g. dosa" value={dish} onChange={e=>setDish(e.target.value)}/></label>
        </div>
      </details>}
      <label>Your question<textarea value={question} rows={2} maxLength={500} required
        placeholder={role === "customer" ? "What sounds good today?" : "Ask about your kitchen"}
        onChange={e => setQuestion(e.target.value)}/></label>
      <button type="submit" disabled={!question.trim() || query.isPending}>{query.isPending ? "Checking data…" : "Ask Tomato"}</button>
    </form>
  </>;
}
