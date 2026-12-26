import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { z } from "zod";
import { env } from "../../config/env.js";
import { pool, withTransaction } from "../../config/database.js";
import { redisClient } from "../../config/redis.js";
import { Errors } from "../../utils/errors.js";
import { accountColumns, digest, newToken, type Account } from "./accountService.js";
import { createSession } from "./sessionService.js";

const ttl = 180;
export const ticketSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const invalid = () => Errors.unauthorized("Passkey verification failed. Sign in again.");
type Pending = { account: Account; generation: number; mode: "enroll" | "register" | "authenticate"; challenge?: string; enrollmentHash?: string };
type Passkey = { credential_id: string; public_key: Buffer; counter: string };
function relyingParty() {
  if (!env.APP_PUBLIC_ORIGIN) throw invalid();
  return { expectedOrigin: env.APP_PUBLIC_ORIGIN, expectedRPID: new URL(env.APP_PUBLIC_ORIGIN).hostname };
}
async function save(pending: Pending) {
  const ticket = newToken();
  await redisClient.set("auth:challenge:" + digest(ticket), JSON.stringify(pending), { EX: ttl });
  return ticket;
}
async function consume(ticket: string, mode?: Pending["mode"]): Promise<Pending> {
  const value = await redisClient.getDel("auth:challenge:" + digest(ticket));
  if (!value) throw invalid();
  const pending = JSON.parse(value) as Pending;
  if (pending.account.role !== "admin" || (mode && pending.mode !== mode)) throw invalid();
  return pending;
}
export async function beginPasskey(account: Account) {
  if (account.role !== "admin") throw invalid();
  const { rows: [record] } = await pool.query<{ mfa_generation: number; credential_id: string | null }>(
    "SELECT c.mfa_generation,p.credential_id FROM account_credentials c LEFT JOIN account_passkeys p ON p.actor_id=c.actor_id WHERE c.actor_id=$1", [account.id],
  );
  if (!record) throw invalid();
  const pending = { account, generation: record.mfa_generation };
  if (!record.credential_id) {
    return { mfa_required: true as const, mode: "enroll" as const, ticket: await save({ ...pending, mode: "enroll" }) };
  }
  const options = await generateAuthenticationOptions({
    rpID: relyingParty().expectedRPID, allowCredentials: [{ id: record.credential_id }],
    userVerification: "required", timeout: ttl * 1000,
  });
  return { mfa_required: true as const, mode: "authenticate" as const, options,
    ticket: await save({ ...pending, mode: "authenticate", challenge: options.challenge }) };
}

export async function beginEnrollment(ticket: string, code: string) {
  const pending = await consume(ticket, "enroll");
  const hash = digest(code);
  const { rowCount } = await pool.query(
    "SELECT 1 FROM account_enrollment e JOIN account_credentials c ON c.actor_id=e.actor_id WHERE e.actor_id=$1 AND e.token_hash=$2 AND e.expires_at>now() AND c.mfa_generation=$3",
    [pending.account.id, hash, pending.generation],
  );
  if (!rowCount) throw invalid();
  const options = await generateRegistrationOptions({
    rpName: "Tomato Live", rpID: relyingParty().expectedRPID, userName: pending.account.email,
    userID: new TextEncoder().encode(pending.account.id), userDisplayName: pending.account.display_name,
    attestationType: "none", timeout: ttl * 1000, authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  return { options, ticket: await save({ ...pending, mode: "register", challenge: options.challenge, enrollmentHash: hash }) };
}

export async function finishPasskey(ticket: string, response: { id: string }) {
  const pending = await consume(ticket);
  if (pending.mode === "enroll" || !pending.challenge) throw invalid();
  const expected = { ...relyingParty(), expectedChallenge: pending.challenge, requireUserVerification: true };
  return withTransaction(async client => {
    // Serialize credential changes, recovery, MFA verification and session issuance.
    const { rows: [record] } = await client.query<{ mfa_generation: number }>(
      "SELECT mfa_generation FROM account_credentials WHERE actor_id=$1 FOR UPDATE", [pending.account.id],
    );
    if (!record || record.mfa_generation !== pending.generation) throw invalid();
    if (pending.mode === "register") {
      const result = await verifyRegistrationResponse({ ...expected, response: response as RegistrationResponseJSON }).catch(() => { throw invalid(); });
      if (!result.verified) throw invalid();
      const used = await client.query(
        "DELETE FROM account_enrollment WHERE actor_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp() RETURNING actor_id",
        [pending.account.id, pending.enrollmentHash],
      );
      if (!used.rowCount) throw invalid();
      const key = result.registrationInfo.credential;
      await client.query("INSERT INTO account_passkeys(credential_id,actor_id,public_key,counter) VALUES ($1,$2,$3,$4)",
        [key.id,pending.account.id,Buffer.from(key.publicKey),key.counter]);
    } else {
      const { rows: [key] } = await client.query<Passkey>(
        "SELECT credential_id,public_key,counter FROM account_passkeys WHERE actor_id=$1 AND credential_id=$2",
        [pending.account.id,response.id],
      );
      if (!key) throw invalid();
      const result = await verifyAuthenticationResponse({
        ...expected, response: response as AuthenticationResponseJSON,
        credential: { id: key.credential_id, publicKey: new Uint8Array(key.public_key), counter: Number(key.counter) },
      }).catch(() => { throw invalid(); });
      if (!result.verified) throw invalid();
      await client.query("UPDATE account_passkeys SET counter=$1 WHERE credential_id=$2", [result.authenticationInfo.newCounter,key.credential_id]);
    }
    return createSession(pending.account, client);
  });
}

// Only call from a trusted operator CLI. Explicit recovery revokes all existing
// sessions and invalidates pending ceremonies; no password-only MFA reset.
export async function issueEnrollment(email: string, recover: boolean) {
  return withTransaction(async client => {
    const { rows: [account] } = await client.query<Account>(
      `SELECT ${accountColumns} FROM account_credentials c JOIN actors a ON a.id=c.actor_id WHERE c.email=$1 FOR UPDATE OF c`, [email],
    );
    if (!account || account.role !== "admin") throw invalid();
    const { rowCount } = await client.query("SELECT 1 FROM account_passkeys WHERE actor_id=$1", [account.id]);
    if (rowCount && !recover) throw Errors.conflict("PASSKEY_EXISTS", "Explicit recovery is required");
    await client.query("UPDATE account_credentials SET mfa_generation=mfa_generation+1 WHERE actor_id=$1", [account.id]);
    await client.query("DELETE FROM account_sessions WHERE actor_id=$1", [account.id]);
    await client.query("DELETE FROM account_passkeys WHERE actor_id=$1", [account.id]);
    const code = newToken();
    await client.query(
      "INSERT INTO account_enrollment(actor_id,token_hash,expires_at) VALUES ($1,$2,now()+interval '30 minutes') ON CONFLICT(actor_id) DO UPDATE SET token_hash=EXCLUDED.token_hash,expires_at=EXCLUDED.expires_at",
      [account.id,digest(code)],
    );
    return { actor_id: account.id, enrollment_code: code, expires_in: 1800 };
  });
}
