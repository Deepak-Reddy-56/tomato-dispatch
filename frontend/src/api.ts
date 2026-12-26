import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
export type Role = "customer" | "restaurant" | "rider" | "admin";
export type Account = {
  id: string;
  role: Role;
  email: string;
  display_name: string;
};
export type Session = {
  account: Account;
  access_token: string;
  expires_in: number;
};
export type MfaChallenge = { mfa_required: true; mode: "enroll"; ticket: string } | {
  mfa_required: true; mode: "authenticate"; ticket: string; options: PublicKeyCredentialRequestOptionsJSON;
};
export type PendingApproval = { approval_pending: true; role: "restaurant" };
export type EnrollmentOptions = { ticket: string; options: PublicKeyCredentialCreationOptionsJSON };
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    signal: options.signal ?? AbortSignal.timeout(15000),
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      payload?.error?.message ?? `Request failed (${response.status})`,
    );
  }
  return (response.status === 204 ? undefined : await response.json()) as T;
}
export const json = (body: unknown, method = "POST"): RequestInit => ({
  method,
  body: JSON.stringify(body),
});
// API field names are retained for compatibility; values are integer paise.
const inr = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2,
});
export const money = (paise: number) => inr.format(paise / 100);
export const short = (id: string) => "#" + id.slice(0, 8);
export const titleCase = (value: string) =>
  value
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/^./, (c) => c.toUpperCase());
export type DeliveryRequest = { request_id: string; expires_at: string };
export type Order = {
  id: string;
  status: string;
  payment_status: string;
  total: number;
  created_at: string;
  assigned_rider_id: string | null;
  restaurant_name: string;
  delivery_request?: DeliveryRequest | null;
};
export type OrderPage = { orders: Order[]; next: string | null };
export type Promotion = { discount_percent: number; ends_at: string; savings_cents: number };
export type Item = {
  id: string;
  name: string;
  price_cents: number;
  available: boolean;
  photo_url?: string | null;
  base_price_cents?: number;
  promotion?: Promotion | null;
};
export type Deal = Item & { restaurant_id: string; restaurant_name: string; promotion: Promotion };
export type Analytics = {
  period_days: 7 | 30;
  timezone: string;
  start_date: string;
  end_date: string;
  observed_at: string;
  summary: {
    placed_orders: number; completed_orders: number; cancelled_orders: number;
    revenue_cents: number; discount_cents: number; average_order_cents: number | null;
  };
  daily: { date: string; placed_orders: number; completed_orders: number; revenue_cents: number }[];
  hourly: { hour: number; placed_orders: number }[];
  top_items: { menu_item_id: string; name: string; quantity: number; revenue_cents: number; discount_cents: number }[];
};
