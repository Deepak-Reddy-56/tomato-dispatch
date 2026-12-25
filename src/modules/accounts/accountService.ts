import { createHash, randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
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
    capacity: z.number().int().min(1).max(2).optional(),
  })
  .strict();
export type Account = {
  id: string;
  role: UserRole;
  email: string;
  display_name: string;
};
type Credential = Account & { password_hash: string };
export const REFRESH_SECONDS = 7 * 24 * 60 * 60;
export const ACCESS_SECONDS = 5 * 60;
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const accountColumns = "a.id, a.role, c.email, c.display_name";

export async function provisionAccount(
  input: z.infer<typeof provisionSchema>,
): Promise<Account> {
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
        "INSERT INTO account_credentials(actor_id,email,display_name,password_hash) VALUES ($1,$2,$3,$4)",
        [account.id, account.email, account.display_name, passwordHash],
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
    `SELECT ${accountColumns}, c.password_hash FROM account_credentials c JOIN actors a ON a.id=c.actor_id WHERE c.email=$1`,
    [email],
  );
  const matches = await verifyPassword(password, record?.password_hash);
  if (!record || !matches)
    throw Errors.unauthorized("Invalid email or password");
  const { password_hash: _discard, ...account } = record;
  return account;
}

export async function accountForActor(
  id: string,
  role: UserRole,
): Promise<Account> {
  const {
    rows: [account],
  } = await pool.query<Account>(
    `SELECT ${accountColumns} FROM account_credentials c JOIN actors a ON a.id=c.actor_id WHERE a.id=$1 AND a.role=$2`,
    [id, role],
  );
  if (!account) throw Errors.unauthorized("Application account required");
  return account;
}

export async function createSession(account: Account): Promise<string> {
  const token = newToken();
  const expiresAt = new Date(Date.now() + REFRESH_SECONDS * 1000);
  await withTransaction(async (client) => {
    await client.query(
      "DELETE FROM account_sessions WHERE actor_id=$1 AND expires_at<=now()",
      [account.id],
    );
    await client.query(
      "INSERT INTO account_sessions(token_hash,actor_id,expires_at) VALUES ($1,$2,$3)",
      [digest(token), account.id, expiresAt],
    );
  });
  return token;
}

export async function rotateSession(
  token: string,
): Promise<{ account: Account; token: string; seconds: number }> {
  return withTransaction(async (client) => {
    // DELETE locks and consumes the previous token. Concurrent replay cannot
    // issue a second refresh session. Retain the absolute expiry.
    const {
      rows: [session],
    } = await client.query<{ actor_id: string; expires_at: Date }>(
      "DELETE FROM account_sessions WHERE token_hash=$1 AND expires_at>clock_timestamp() RETURNING actor_id,expires_at",
      [digest(token)],
    );
    if (!session) throw Errors.unauthorized("Session expired; please sign in");
    const {
      rows: [account],
    } = await client.query<Account>(
      `SELECT ${accountColumns} FROM account_credentials c JOIN actors a ON a.id=c.actor_id WHERE a.id=$1`,
      [session.actor_id],
    );
    if (!account) throw Errors.unauthorized("Session expired; please sign in");
    const next = newToken();
    await client.query(
      "INSERT INTO account_sessions(token_hash,actor_id,expires_at) VALUES ($1,$2,$3)",
      [digest(next), account.id, session.expires_at],
    );
    return {
      account,
      token: next,
      seconds: Math.max(
        1,
        Math.floor((session.expires_at.getTime() - Date.now()) / 1000),
      ),
    };
  });
}

export async function revokeSession(token: string): Promise<void> {
  await pool.query("DELETE FROM account_sessions WHERE token_hash=$1", [
    digest(token),
  ]);
}
