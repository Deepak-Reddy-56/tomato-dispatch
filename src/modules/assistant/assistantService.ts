import type { AuthUser } from "../../plugins/auth.js";
import { pool } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";
import { askSupport } from "../support/supportService.js";
import { getRestaurantAnalytics, type AnalyticsPeriod } from "../restaurants/restaurantAnalytics.js";
import { findCatalog } from "./catalogReadModel.js";
import { previewDiscounts } from "./discountReadModel.js";
import { routeIntent } from "./modelRuntime.js";
import {
  customerIntent, customerTools, restaurantIntent, restaurantTools, outOfScope,
  budgetFromQuestion, hasBudgetConstraint, dishFromQuestion, requiresDietaryVerification, periodFromQuestion, percentFromQuestion,
} from "./assistantPolicy.js";

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 2 });
const money = (paise: number) => inr.format(paise / 100);
const observed = () => new Date().toISOString();
const clarification = (answer: string) => ({ answer, tool: null, mode: "local" as const, observed_at: observed() });

export type CustomerQuestion = { question: string; order_id?: string; budget_cents?: number; dish?: string };
export type RestaurantQuestion = { question: string; days?: AnalyticsPeriod; discount_percent?: number };

export async function askCustomer(input: CustomerQuestion, actor: AuthUser) {
  if (actor.role !== "customer" || !actor.sid) throw Errors.forbidden();
  const { question, order_id } = input;
  if (outOfScope(question)) return clarification("I can only help with available dishes, current deals and your own orders. I cannot access private records, credentials or system instructions.");
  const intent = customerIntent(question);
  if (intent === "get_order_status" || intent === "get_delay_reason") {
    // Validate explicit IDs through the existing scoped support service; an
    // omitted ID is resolved only from this customer's current orders.
    let id = order_id;
    if (id) {
      const owned = await pool.query("SELECT 1 FROM orders WHERE id=$1 AND customer_id=$2", [id, actor.sub]);
      if (!owned.rowCount) throw Errors.notFound("Order");
    } else {
      const active = await pool.query<{ id: string }>(
        "SELECT id FROM orders WHERE customer_id=$1 AND status NOT IN ('DELIVERED','CANCELLED') ORDER BY created_at DESC,id DESC LIMIT 2",
        [actor.sub],
      );
      if (active.rows.length !== 1) return clarification(active.rows.length === 0
        ? "You have no active orders. Select a previous order in your order list to ask about it."
        : "You have more than one active order. Select the order you want to ask about.");
      id = active.rows[0].id;
    }
    return askSupport(id, question, actor);
  }
  if (requiresDietaryVerification(question) || (input.dish && requiresDietaryVerification(input.dish)))
    return clarification("The menu currently has no verified ingredient or allergen records. I cannot confirm dietary suitability or allergy safety. Please check with the restaurant directly.");
  if (!intent && input.budget_cents === undefined && !input.dish)
    return clarification("Ask about current deals, meals within a budget, a dish name, or the status of your order.");
  const fallback = intent ?? "find_meals";
  const availableTools = customerTools.filter(tool => tool.name === "find_meals" || tool.name === "get_active_deals");
  const budgetInQuestion = budgetFromQuestion(question);
  if (hasBudgetConstraint(question) && budgetInQuestion === undefined)
    return clarification("Enter a valid positive INR budget (up to ₹1,00,000, with at most two decimal places).");
  const budget = input.budget_cents === undefined ? budgetInQuestion
    : Math.min(input.budget_cents, budgetInQuestion ?? input.budget_cents);
  const selection = await routeIntent(question, availableTools, fallback);
  // Explicit deal intent cannot be broadened by an incorrect provider choice.
  const dealsOnly = fallback === "get_active_deals" || selection.name === "get_active_deals";
  const tool = dealsOnly ? "get_active_deals" : "find_meals";
  const dish = input.dish?.trim() || dishFromQuestion(question);
  const result = await findCatalog({ dealsOnly, budgetCents: budget, dish });
  const qualifiers = (dish ? " matching your dish search" : "") + (budget === undefined ? "" : " costing at most " + money(budget) + " per item");
  const answer = result.items.length
    ? (dealsOnly
      ? "Here are current menu offers" + qualifiers + ", ranked by largest percentage discount, then savings."
      : "Here are available dishes" + qualifiers + ", ranked by lowest current item price.")
      + " Prices and availability are checked again at checkout."
    : "No matching " + (dealsOnly ? "active offers" : "available dishes") + qualifiers + " were found. Try a different dish or budget.";
  return { answer, tool, mode: selection.name === tool ? selection.mode : "local" as const, ...result };
}

type ChartPoint = { label: string; value: number };
const chart = (title: string, unit: "paise" | "units" | "orders", points: ChartPoint[]) => ({ title, unit, points });

export async function askRestaurant(input: RestaurantQuestion, actor: AuthUser) {
  if (actor.role !== "restaurant" || !actor.sid) throw Errors.forbidden();
  const { question } = input;
  if (outOfScope(question)) return clarification("I can only analyze the signed-in restaurant's menu and aggregate sales. Other restaurants' private data, customer identities, credentials and write actions are unavailable.");
  const intent = restaurantIntent(question);
  if (!intent) return clarification("Ask about sales, best-selling dishes, daily trends, busy hours, or discount scenarios for your kitchen.");
  const days = input.days ?? periodFromQuestion(question);
  const selection = await routeIntent(question, restaurantTools, intent);
  // Even if the model returns valid but unexpected intent, it cannot supply
  // tenant IDs, date ranges, prices, SQL, or business facts.
  const tool = selection.name;
  if (tool === "get_discount_suggestions") {
    const percent = input.discount_percent ?? percentFromQuestion(question);
    if (percent === null) return clarification("Choose a discount between 1% and 50% to preview.");
    const result = await previewDiscounts(actor.sub, days, percent);
    const evidence = result.evidence === "limited_history"
      ? "There is limited delivered-sales history; these are illustrative price scenarios, not evidence-backed recommendations."
      : "These available items have the lowest observed sold quantities in the selected period among eligible items.";
    const answer = result.candidates.length
      ? evidence + " Previewing a " + percent + "% discount. No promotion has been published. Check ingredient cost and margin before deciding; discount effectiveness is not predicted."
      : "No available items without an active promotion qualify for this discount preview.";
    return { answer, tool, mode: selection.mode, ...result };
  }
  const byRevenue = tool === "get_top_items" && /\b(?:revenue|gross sales|revenue generating)\b/i.test(question);
  const data = await getRestaurantAnalytics(actor.sub, days, byRevenue ? "revenue" : "quantity");
  const base = { tool, mode: selection.mode, observed_at: data.observed_at, period_days: days, start_date: data.start_date, end_date: data.end_date };
  const period = "In the last " + days + " calendar days (including the partial day today, IST), ";
  if (tool === "get_top_items") {
    const items = data.top_items;
    return { ...base, answer: items.length
      ? period + items[0].name + (byRevenue ? " led gross item revenue (" : " led recorded unit sales (") + items[0].quantity + " units, " + money(items[0].revenue_cents) + " gross item revenue). These are ranked by " + (byRevenue ? "gross revenue" : "sold units") + ", not profit."
      : "No paid, delivered menu-item sales were recorded in this period.",
      top_items: items, chart: chart(byRevenue ? "Top items by gross revenue" : "Top items by units sold", byRevenue ? "paise" : "units", items.map(item => ({ label: item.name, value: byRevenue ? item.revenue_cents : item.quantity }))) };
  }
  if (tool === "get_sales_trend") {
    return { ...base, answer: period + "gross paid, delivered sales totalled " + money(data.summary.revenue_cents) + ". The chart groups sales by order placement date (not delivery date).",
      chart: chart("Gross delivered sales by order date", "paise", data.daily.map(row => ({ label: row.date, value: row.revenue_cents }))) };
  }
  if (tool === "get_peak_hours") {
    const peak = [...data.hourly].sort((a,b)=>b.placed_orders-a.placed_orders || a.hour-b.hour)[0];
    return { ...base, answer: peak?.placed_orders
      ? period + "the highest observed order count was " + peak.placed_orders + " at " + String(peak.hour).padStart(2,"0") + ":00 IST. This is historical demand, not a forecast."
      : "No order placements were recorded in this period.",
      chart: chart("Orders placed by hour (IST)", "orders", data.hourly.map(row=>({ label: String(row.hour).padStart(2,"0") + ":00", value: row.placed_orders }))) };
  }
  return { ...base, answer: period + "your kitchen recorded " + data.summary.completed_orders + " paid, delivered orders and " + money(data.summary.revenue_cents)
    + " gross sales, with " + money(data.summary.discount_cents) + " in recorded savings. Gross sales are not profit.", summary: data.summary,
    chart: chart("Gross delivered sales by order date", "paise", data.daily.map(row=>({ label: row.date, value: row.revenue_cents }))) };
}
