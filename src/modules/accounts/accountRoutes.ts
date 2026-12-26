import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { env } from "../../config/env.js";
import { pool } from "../../config/database.js";
import { redisClient } from "../../config/redis.js";
import { limitRequests } from "../../plugins/rateLimit.js";
import { AppError, Errors } from "../../utils/errors.js";
import {
  ACCESS_SECONDS,
  accountForActor,
  authenticateCredentials,
  credentialsSchema,
  digest,
  identitySchema,
  provisionAccount,
  provisionSchema,
} from "./accountService.js";

import { createSession, revokeSession, revokeAllSessions, rotateSession, requireApplicationSession, type Session } from "./sessionService.js";
import { beginPasskey, beginEnrollment, finishPasskey, ticketSchema } from "./passkeyService.js";

const cookieName =
  env.NODE_ENV === "production" ? "__Host-tomato_session" : "tomato_session";
const cookie = (token: string, seconds: number) =>
  `${cookieName}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${env.NODE_ENV === "production" ? "; Secure" : ""}`;
function readSession(request: FastifyRequest): string | undefined {
  const matches = (request.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(cookieName + "="));
  if (matches.length !== 1) return;
  const value = matches[0].slice(cookieName.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}
async function sameOrigin(request: FastifyRequest) {
  // Explicit trusted public origin; never rely on forwarded host supplied by
  // a client. All cookie mutations are POST with an exact Origin.
  if (!env.APP_PUBLIC_ORIGIN)
    throw new AppError(
      503,
      "ACCOUNT_ORIGIN_UNCONFIGURED",
      "Account login has not been configured",
    );
  if (request.headers.origin !== env.APP_PUBLIC_ORIGIN)
    throw Errors.forbidden("Cross-origin authentication request");
}
async function limitIdentity(scope: string, identity: string, max: number, seconds: number) {
  const count = await redisClient.eval(
    "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",
    { keys: ["rate:" + scope + ":" + digest(identity)], arguments: [String(seconds)] },
  );
  if (Number(count) > max)
    throw new AppError(
      429,
      "RATE_LIMITED",
      "Too many attempts; try again later",
    );
}
function issue(
  app: FastifyInstance,
  reply: FastifyReply,
  { account, token, seconds, sid }: Session,
) {
  reply.header("Set-Cookie", cookie(token, seconds));
  return {
    account,
    access_token: app.jwt.sign(
      { sub: account.id, role: account.role, sid },
      { expiresIn: `${ACCESS_SECONDS}s` },
    ),
    expires_in: ACCESS_SECONDS,
  };
}
const tag = { tags: ["Accounts"] };
const bearer = { ...tag, security: [{ bearerAuth: [] }] };
export async function registerAccountRoutes(app: FastifyInstance) {
  app.get("/api/auth/config", { schema: tag }, async () => ({
    signup_enabled: env.ENABLE_CUSTOMER_SIGNUP && !!env.APP_PUBLIC_ORIGIN,
  }));
  app.post(
    "/api/auth/register",
    {
      preHandler: [sameOrigin, limitRequests("account-register", 5, 600)],
      schema: tag,
      bodyLimit: 2048,
    },
    async (request, reply) => {
      if (!env.ENABLE_CUSTOMER_SIGNUP)
        throw Errors.forbidden("Public registration is disabled");
      const { age_confirmed: _, role, ...input } = identitySchema.extend({
        age_confirmed: z.literal(true),
        role: z.enum(["customer", "restaurant", "rider"]).default("customer"),
      }).parse(request.body);
      await limitIdentity("register-global", "all", 60, 60);
      await limitIdentity("register-email", input.email, 3, 3600);
      const pendingApproval = role === "restaurant";
      const account = await provisionAccount({ ...input, role }, { ageConfirmed: true, pendingApproval });
      reply.code(201);
      if (pendingApproval) return { approval_pending: true, role: "restaurant" };
      return issue(app, reply, await createSession(account));
    },
  );
  app.post(
    "/api/auth/login",
    {
      preHandler: [sameOrigin, limitRequests("account-login", 60, 60)],
      schema: tag,
      bodyLimit: 2048,
    },
    async (request, reply) => {
      const input = credentialsSchema.parse(request.body);
      await limitIdentity("login-email", input.email, 8, 600);
      await limitIdentity("login-global", "all", 120, 60);
      const account = await authenticateCredentials(
        input.email,
        input.password,
      );
      if (account.role === "admin") return beginPasskey(account);
      return issue(app, reply, await createSession(account));
    },
  );
  const mfaOptions = { preHandler: [sameOrigin, limitRequests("account-mfa", 30, 60)], schema: tag, bodyLimit: 32768 };
  app.post("/api/auth/mfa/enroll", mfaOptions, async request => {
    const { ticket, code } = z.object({ ticket: ticketSchema, code: ticketSchema }).strict().parse(request.body);
    return beginEnrollment(ticket, code);
  });
  app.post("/api/auth/mfa/verify", mfaOptions, async (request, reply) => {
    const { ticket, response } = z.object({ ticket: ticketSchema, response: z.object({ id: z.string().min(1).max(2048) }).passthrough() }).strict().parse(request.body);
    return issue(app, reply, await finishPasskey(ticket, response));
  });
  app.post(
    "/api/auth/refresh",
    {
      preHandler: [sameOrigin, limitRequests("account-refresh", 300, 60)],
      schema: tag,
      bodyLimit: 1024,
    },
    async (request, reply) => {
      const token = readSession(request);
      if (!token) throw Errors.unauthorized("Session expired; please sign in");
      const result = await rotateSession(token);
      return issue(app, reply, result);
    },
  );
  app.post(
    "/api/auth/logout",
    { preHandler: sameOrigin, schema: tag },
    async (request, reply) => {
      const token = readSession(request);
      if (token) await revokeSession(token);
      return reply.header("Set-Cookie", cookie("", 0)).code(204).send();
    },
  );
  app.post("/api/auth/logout-all", { preHandler: [sameOrigin, app.authenticate], schema: bearer }, async (request, reply) => {
    requireApplicationSession(request.user);
    await revokeAllSessions(request.user.sub);
    return reply.header("Set-Cookie", cookie("", 0)).code(204).send();
  });
  app.get(
    "/api/auth/me",
    { preHandler: app.authenticate, schema: bearer },
    (request) => { requireApplicationSession(request.user); return accountForActor(request.user.sub, request.user.role); },
  );
  app.post(
    "/api/accounts",
    {
      preHandler: [
        app.requireRole("admin"),
        limitRequests("account-provision", 20, 60),
      ],
      schema: bearer,
      bodyLimit: 2048,
    },
    async (request, reply) => {
      requireApplicationSession(request.user);
      await accountForActor(request.user.sub, "admin");
      // Admin accounts can only be provisioned from an operator-controlled CLI.
      const input = provisionSchema
        .extend({ role: z.enum(["restaurant", "rider"]) })
        .parse(request.body);
      const account = await provisionAccount(input);
      return reply.code(201).send(account);
    },
  );
  app.get("/api/accounts/pending", {
    preHandler: app.requireRole("admin"),
    schema: bearer,
  }, async (request) => {
    requireApplicationSession(request.user);
    await accountForActor(request.user.sub, "admin");
    const { after } = z.object({ after: z.string().uuid().optional() }).strict().parse(request.query);
    const { rows } = await pool.query(
      `SELECT c.actor_id AS id, c.display_name, c.email
       FROM account_credentials c JOIN actors a ON a.id=c.actor_id
       WHERE a.role='restaurant' AND c.approval_status='pending'
         AND ($1::uuid IS NULL OR c.actor_id>$1)
       ORDER BY c.actor_id LIMIT 51`, [after ?? null],
    );
    return { accounts: rows.slice(0, 50), next: rows.length > 50 ? rows[49].id : null };
  });
  app.post("/api/accounts/:id/approve", {
    preHandler: [sameOrigin, app.requireRole("admin"), limitRequests("account-approve", 30, 60)],
    schema: bearer,
    bodyLimit: 1024,
  }, async (request) => {
    requireApplicationSession(request.user);
    await accountForActor(request.user.sub, "admin");
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params);
    z.object({}).strict().parse(request.body ?? {});
    // Compare-and-set: only pending restaurant applications may be approved.
    const { rowCount } = await pool.query(
      `UPDATE account_credentials c SET approval_status='approved', approved_at=now(), approved_by=$2
       FROM actors a WHERE a.id=c.actor_id AND a.role='restaurant'
         AND c.actor_id=$1 AND c.approval_status='pending'`, [id, request.user.sub],
    );
    if (!rowCount) throw Errors.conflict("NOT_PENDING", "This restaurant has no pending application");
    return { id, approval_status: "approved" };
  });

}
