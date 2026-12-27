import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { MAX_APPLICATION_RIDER_CAPACITY } from "../riders/riderCapacityService.js";
import { pool, withTransaction } from "../../config/database.js";
import type { UserRole } from "../../plugins/auth.js";
import { Errors } from "../../utils/errors.js";
import { hashPassword, verifyPassword } from "./password.js";

export const emailSchema = z
  .string()
  .trim()
  .email()
  .max(254)
  .transform((value) => value.toLowerCase());
export const credentialsSchema = z
  .object({ email: emailSchema, password: z.string().min(1).max(128) })
  .strict();
export const identitySchema = z
  .object({
    email: emailSchema,
    password: z.string().min(12).max(128),
    display_name: z.string().trim().min(1).max(100),
  })
  .strict();
export const provisionSchema = identitySchema
  .extend({
    role: z.enum(["admin", "customer", "restaurant", "rider"]),
    capacity: z.number().int().min(1).max(MAX_APPLICATION_RIDER_CAPACITY).optional(),
  })
  .strict();
export type Account = {
  id: string;
  role: UserRole;
  email: string;
  display_name: string;
};
type Credential = Account & { password_hash: string; approval_status: "approved" | "pending" };
export const REFRESH_SECONDS = 7 * 24 * 60 * 60;
export const ACCESS_SECONDS = 5 * 60;
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");
export const accountColumns = "a.id, a.role, c.email, c.display_name";

export async function provisionAccount(
  input: z.infer<typeof provisionSchema>,
  options: { ageConfirmed?: boolean; pendingApproval?: boolean } = {},
): Promise<Account> {
  if (options.pendingApproval && input.role !== "restaurant") throw new Error("Only restaurant registrations require approval");
  const passwordHash = await hashPassword(input.password);
  const account = {
    id: randomUUID(),
    role: input.role,
    email: input.email,
    display_name: input.display_name,
  };
  try {
    return await withTransaction(async (client) => {
      await client.query("INSERT INTO actors(id, role) VALUES ($1,$2)", [
        account.id,
        account.role,
      ]);
      await client.query(
        "INSERT INTO account_credentials(actor_id,email,display_name,password_hash,approval_status) VALUES ($1,$2,$3,$4,$5)",
        [account.id, account.email, account.display_name, passwordHash, options.pendingApproval ? "pending" : "approved"],
      );
      if (options.ageConfirmed) await client.query(
        "UPDATE account_credentials SET age_confirmed_at=now(),age_policy_version='2026-12-v1' WHERE actor_id=$1", [account.id],
      );
      if (account.role === "rider") {
        await client.query(
          "INSERT INTO riders(actor_id,capacity) VALUES ($1,$2)",
          [account.id, input.capacity ?? 2],
        );
      }
      return account;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23505")
      throw Errors.conflict(
        "ACCOUNT_EXISTS",
        "An account with that email already exists",
      );
    throw error;
  }
}

export async function authenticateCredentials(
  email: string,
  password: string,
): Promise<Account> {
  const {
    rows: [record],
  } = await pool.query<Credential>(
    `SELECT ${accountColumns}, c.password_hash, c.approval_status FROM account_credentials c JOIN actors a ON a.id=c.actor_id WHERE c.email=$1`,
    [email],
  );
  const matches = await verifyPassword(password, record?.password_hash);
  if (!record || !matches)
    throw Errors.unauthorized("Invalid email or password");
  if (record.approval_status !== "approved")
    throw Errors.forbidden("Your restaurant registration is awaiting administrator approval.");
  const { password_hash: _discard, approval_status: _approval, ...account } = record;
  return account;
}

export async function accountForActor(
  id: string,
  role: UserRole,
): Promise<Account> {
  const {
    rows: [account],
  } = await pool.query<Account>(
    `SELECT ${accountColumns} FROM account_credentials c JOIN actors a ON a.id=c.actor_id WHERE a.id=$1 AND a.role=$2 AND c.approval_status='approved'`,
    [id, role],
  );
  if (!account) throw Errors.unauthorized("Application account required");
  return account;
}
