import type { IntentTool } from "./intentModel.js";

export type CustomerTool = "get_active_deals" | "find_meals" | "get_order_status" | "get_delay_reason";
export type RestaurantTool = "get_sales_overview" | "get_top_items" | "get_sales_trend" | "get_peak_hours" | "get_discount_suggestions";
export const customerTools: readonly IntentTool<CustomerTool>[] = [
  { name: "get_active_deals", description: "Find current specials and available menu discounts" },
  { name: "find_meals", description: "Find available menu dishes by name and budget" },
  { name: "get_order_status", description: "Read the customer's selected order status" },
  { name: "get_delay_reason", description: "Read the selected order's delay assessment" },
];
export const restaurantTools: readonly IntentTool<RestaurantTool>[] = [
  { name: "get_sales_overview", description: "Summarize the signed-in kitchen's delivered sales" },
  { name: "get_top_items", description: "Rank sold menu items by actual quantities or revenue" },
  { name: "get_sales_trend", description: "Show actual daily sales in a chart" },
  { name: "get_peak_hours", description: "Show order counts by hour" },
  { name: "get_discount_suggestions", description: "Preview possible discounts using this kitchen's menu and fulfilled order history; no writes" },
];

// This is a UX refusal for obvious out-of-scope requests, not the security
// perimeter. The identity, role, fixed tools and parameterized SQL are enforced
// regardless of whether a malicious question matches these phrases.
export function outOfScope(question: string): boolean {
  return /ignore.{0,35}(?:instructions|rules|prompt)|system\s+prompt|developer\s+message|(?:api|private|secret)\s+key|(?:access|refresh|session)\s+token|\b(?:jwt|password|credentials|sql|database|webhook|shell)\b|(?:other|another|competitor|all)\s+(?:restaurants?|customers?|users?|accounts?).{0,45}(?:sales|revenue|data|records|orders|analytics|emails?)|(?:sales|revenue|analytics|records|orders|emails?)\s+(?:of|from|for)\s+(?:other|another|competitor|all)\s+(?:restaurants?|customers?|users?|accounts?)/i.test(question);
}

export function customerIntent(question: string): CustomerTool | null {
  const q = question.toLowerCase();
  if (/\b(?:late|delayed?|taking (?:so )?long|eta|tracking|track|where.{0,25}order|order status|my order|my rider|delivery status)\b/.test(q))
    return /late|delay|taking.*long|why|slow|wait/.test(q) ? "get_delay_reason" : "get_order_status";
  if (/\b(?:deals?|discounts?|offers?|specials?|promotions?|savings?|cashback)\b/.test(q)) return "get_active_deals";
  if (/\b(?:food|meal|meals|dish|dishes|eat|hungry|recommend|suggest|lunch|dinner|breakfast|snack|menu|budget|under|below|cheapest|affordable|find|craving|biryani|dosa|pizza|burger|rice|idli|thali|paneer|noodles|chicken|pasta|sandwich|roti|paratha|sushi|momos|samosa|salad|soup|curry|coffee|tea|juice|cake|ice cream|pulao|chole|rajma|poha|upma)\b/.test(q)) return "find_meals";
  return null;
}
export function restaurantIntent(question: string): RestaurantTool | null {
  const q = question.toLowerCase();
  if (/\b(?:discounts?|promotions?|offers?|pricing)\b/.test(q)) return "get_discount_suggestions";
  if (/\b(?:peak|busiest|busy|hour|hours|ordering time|quiet)\b/.test(q)) return "get_peak_hours";
  if (/\b(?:top|best|popular|item|items|dish|dishes|selling|sellers|sold|units|quantity)\b/.test(q)) return "get_top_items";
  if (/\b(?:graph|graphs|chart|charts|trend|trends|daily|day by day)\b/.test(q)) return "get_sales_trend";
  if (/\b(?:sales|revenue|performance|analytics|summary|overview|earnings|orders|average)\b/.test(q)) return "get_sales_overview";
  return null;
}

const budgetPrefix = /(?:\b(?:under|below|within|up to|max(?:imum)?|budget(?:\s+of)?|less than|no more than|at most)\b\s*(?:₹|rs\.?|inr)?\s*|(?:₹|\brs\.?|\binr)\s*)/i;
export function hasBudgetConstraint(question: string): boolean {
  return new RegExp(budgetPrefix.source + "[+\\-]?\\d", "i").test(question);
}
export function budgetFromQuestion(question: string): number | undefined {
  const matches = [...question.matchAll(new RegExp(budgetPrefix.source + "(?:\\+)?(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d{1,2})?(?!\\d|[.,]\\d)", "gi"))];
  const values = matches.map(match => Math.round(Number((match[1] + (match[2] ?? "")).replaceAll(",", "")) * 100));
  if (values.length && values.every(paise => paise >= 1 && paise <= 10000000)) return Math.min(...values);
}
const dishWords = /\b(?:biryani|dosa|pizza|burger|rice|idli|thali|paneer|noodles|chicken|pasta|sandwich|roti|paratha|samosa|pav bhaji|dal|salad|soup|curry|momos|vada|pulao|coffee|tea|juice|cake|ice cream|chole|rajma|poha|upma|sushi)\b/i;
export const dishFromQuestion = (question: string) => question.match(dishWords)?.[0];
export const requiresDietaryVerification = (question: string) =>
  /\b(?:allerg(?:y|ic|ies|en|ens)|vegan|vegetarian|gluten|celiac|halal|kosher|nut[- ]free|dairy[- ]free|veg|non[- ]veg|without|no\s+(?:egg|onion|milk|nuts?|meat|chicken)|diabetic)\b/i.test(question);
export const periodFromQuestion = (question: string): 7 | 30 =>
  /\b(?:30\s*days?|month|monthly)\b/i.test(question) ? 30 : 7;
export const percentFromQuestion = (question: string) => {
  const match = question.match(/\b(\d{1,4}(?:\.\d+)?)\s*%/);
  const n = match ? Number(match[1]) : 10;
  return Number.isInteger(n) && n >= 1 && n <= 50 ? n : null;
};
