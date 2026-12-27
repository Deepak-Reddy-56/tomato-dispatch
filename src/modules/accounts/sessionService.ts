import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool, withTransaction } from "../../config/database.js";
import { Errors } from "../../utils/errors.js";
import type { AuthUser } from "../../plugins/auth.js";
import { type Account, accountColumns, digest, newToken, REFRESH_SECONDS } from "./accountService.js";

export type Session = { account: Account; token: string; sid: string; seconds: number };
const expired = () => Errors.unauthorized("Session expired; please sign in");

export async function createSession(account: Account, client?: PoolClient): Promise<Session> {
  const save = async (db: PoolClient) => {
    const token = newToken(), sid = randomUUID();
    await db.query("DELETE FROM account_sessions WHERE actor_id=$1 AND expires_at<=now()", [account.id]);
    await db.query(
      "INSERT INTO account_sessions(token_hash,actor_id,session_id,expires_at) VALUES ($1,$2,$3,now()+$4*interval '1 second')",
      [digest(token), account.id, sid, REFRESH_SECONDS],
    );
    return { account, token, sid, seconds: REFRESH_SECONDS };
  };
  return client ? save(client) : withTransaction(save);
}

type StoredSession = { actor_id: string; session_id: string; token_hash: string; expires_at: Date };
async function lockSession(client: PoolClient, hash: string): Promise<StoredSession | undefined> {
  // Locate the stable family ID with an MVCC snapshot, then lock the family.
  // A concurrent rotation may have moved the hash to history before our lock.
  const { rows: [match] } = await client.query<{ session_id: string }>(
    "SELECT session_id FROM account_sessions WHERE token_hash=$1 UNION SELECT session_id FROM account_refresh_history WHERE token_hash=$1", [hash],
  );
  if (!match) return;
  const { rows: [session] } = await client.query<StoredSession>(
    "SELECT actor_id,session_id,token_hash,expires_at FROM account_sessions WHERE session_id=$1 FOR UPDATE", [match.session_id],
  );
  return session;
}

export async function rotateSession(token: string): Promise<Session> {
  const hash = digest(token);
  const result = await withTransaction(async client => {
    const session = await lockSession(client, hash);
    if (!session) return;
    const seconds = Math.floor((session.expires_at.getTime()-Date.now())/1000);
    if (session.token_hash !== hash || seconds <= 0) {
      // Deleting the family also removes its consumed token hashes. Commit the
      // revocation before reporting unauthorized; never roll back replay handling.
      await client.query("DELETE FROM account_sessions WHERE session_id=$1", [session.session_id]);
      return;
    }
    const { rows: [account] } = await client.query<Account>(
      `SELECT ${accountColumns} FROM account_credentials c JOIN actors a ON a.id=c.actor_id WHERE a.id=$1 AND c.approval_status='approved'`, [session.actor_id],
    );
    if (!account) return;
    const next = newToken();
    await client.query("INSERT INTO account_refresh_history(token_hash,session_id) VALUES ($1,$2)", [hash, session.session_id]);
    await client.query("UPDATE account_sessions SET token_hash=$1 WHERE session_id=$2", [digest(next), session.session_id]);
    return { account, token: next, sid: session.session_id, seconds };
  });
  if (!result) throw expired();
  return result;
}

export async function revokeSession(token: string): Promise<void> {
  await withTransaction(async client => {
    const session = await lockSession(client, digest(token));
    if (session) await client.query("DELETE FROM account_sessions WHERE session_id=$1", [session.session_id]);
  });
}

// Read-only authentication for browser document/asset navigation. Only the
// current refresh token is valid; consumed rotation history never grants access.
// Do not rotate here: parallel browser asset requests share the same cookie.
export async function roleForSessionToken(token: string): Promise<Account["role"] | undefined> {
  const { rows: [account] } = await pool.query<{ role: Account["role"] }>(
    `SELECT a.role FROM account_sessions s
      JOIN actors a ON a.id=s.actor_id
      JOIN account_credentials c ON c.actor_id=s.actor_id
      WHERE s.token_hash=$1 AND c.approval_status='approved' AND s.expires_at>clock_timestamp()`,
    [digest(token)],
  );
  return account?.role;
}

export async function sessionIsActive(user: AuthUser): Promise<boolean> {
  // Evaluation JWTs have no session ID and retain their original contract.
  if (!user.sid) return true;
  const { rowCount } = await pool.query(
    "SELECT 1 FROM account_sessions s JOIN actors a ON a.id=s.actor_id JOIN account_credentials c ON c.actor_id=s.actor_id WHERE c.approval_status='approved' AND s.session_id=$1 AND s.actor_id=$2 AND a.role=$3 AND s.expires_at>clock_timestamp()",
    [user.sid,user.sub,user.role],
  );
  return rowCount === 1;
}

export function requireApplicationSession(user: AuthUser): void {
  if (!user.sid) throw Errors.unauthorized("Application session required");
}

export async function revokeAllSessions(actorId: string): Promise<void> {
  await withTransaction(async client => {
    await client.query("SELECT actor_id FROM account_credentials WHERE actor_id=$1 FOR UPDATE", [actorId]);
    await client.query("DELETE FROM account_sessions WHERE actor_id=$1", [actorId]);
  });
}
