import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { env } from "../../config/env.js";
import { redisClient } from "../../config/redis.js";
import { limitRequests } from "../../plugins/rateLimit.js";
import { AppError, Errors } from "../../utils/errors.js";
import {
  ACCESS_SECONDS,
  REFRESH_SECONDS,
  accountForActor,
  authenticateCredentials,
  createSession,
  credentialsSchema,
  digest,
  identitySchema,
  provisionAccount,
  provisionSchema,
  revokeSession,
  rotateSession,
  type Account,
} from "./accountService.js";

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
async function limitEmail(email: string) {
  const count = await redisClient.eval(
    "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],ARGV[1]) end; return n",
    { keys: ["rate:login-email:" + digest(email)], arguments: ["600"] },
  );
  if (Number(count) > 8)
    throw new AppError(
      429,
      "RATE_LIMITED",
      "Too many attempts; try again later",
    );
}
function issue(
  app: FastifyInstance,
  reply: FastifyReply,
  account: Account,
  token: string,
  seconds = REFRESH_SECONDS,
) {
  reply.header("Set-Cookie", cookie(token, seconds));
  return {
    account,
    access_token: app.jwt.sign(
      { sub: account.id, role: account.role },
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
      preHandler: [sameOrigin, limitRequests("account-register", 15, 60)],
      schema: tag,
      bodyLimit: 2048,
    },
    async (request, reply) => {
      if (!env.ENABLE_CUSTOMER_SIGNUP)
        throw Errors.forbidden("Customer registration is disabled");
      const input = identitySchema.parse(request.body);
      await limitEmail(input.email);
      const account = await provisionAccount({ ...input, role: "customer" });
      const token = await createSession(account);
      reply.code(201);
      return issue(app, reply, account, token);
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
      await limitEmail(input.email);
      const account = await authenticateCredentials(
        input.email,
        input.password,
      );
      return issue(app, reply, account, await createSession(account));
    },
  );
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
      return issue(app, reply, result.account, result.token, result.seconds);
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
  app.get(
    "/api/auth/me",
    { preHandler: app.authenticate, schema: bearer },
    (request) => accountForActor(request.user.sub, request.user.role),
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
      await accountForActor(request.user.sub, "admin");
      // Admin accounts can only be provisioned from an operator-controlled CLI.
      const input = provisionSchema
        .extend({ role: z.enum(["restaurant", "rider"]) })
        .parse(request.body);
      return reply.code(201).send(await provisionAccount(input));
    },
  );
}
