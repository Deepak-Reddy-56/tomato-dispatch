import fastifyJwt from "@fastify/jwt";
import { z } from "zod";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { env } from "../config/env.js";
import { sessionIsActive } from "../modules/accounts/sessionService.js";
import { Errors } from "../utils/errors.js";

const authUserSchema = z.object({
  sub: z.string().uuid(),
  role: z.enum(["customer", "restaurant", "rider", "admin"]),
  sid: z.string().uuid().optional(),
  exp: z.number().int().positive().optional(),
});
export type UserRole = z.infer<typeof authUserSchema>["role"];

export interface AuthUser {
  sub: string; // Actor ID (user/rider/restaurant UUID)
  role: UserRole;
  exp?: number;
  sid?: string;
}

declare module "@fastify/jwt" {
  interface FastifyJWT {
    payload: AuthUser;
    user: AuthUser;
  }
}

declare module "fastify" {
  interface FastifyInstance {
    authenticate: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    requireRole: (
      ...roles: UserRole[]
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

export async function registerAuth(app: FastifyInstance) {
  await app.register(fastifyJwt, {
    secret: env.JWT_SECRET,
    sign: { algorithm: "HS256" },
    verify: {
      algorithms: ["HS256"],
      // Production tokens must have a finite lifetime. Local tests can still
      // issue disposable fixture tokens without expiry.
      ...(env.NODE_ENV === "production" ? { requiredClaims: ["exp"] } : {}),
    },
  });

  app.decorate("authenticate", async (request: FastifyRequest) => {
    try {
      await request.jwtVerify();
      authUserSchema.parse(request.user);
    } catch {
      throw Errors.unauthorized("Invalid or missing Bearer token");
    }
    if (!(await sessionIsActive(request.user))) throw Errors.unauthorized("Session expired; please sign in");
  });

  app.decorate("requireRole", (...roles: UserRole[]) => {
    return async (request: FastifyRequest, reply: FastifyReply) => {
      await app.authenticate(request, reply);
      if (!roles.includes(request.user.role)) {
        throw Errors.forbidden(`Requires one of roles: ${roles.join(", ")}`);
      }
    };
  });
}