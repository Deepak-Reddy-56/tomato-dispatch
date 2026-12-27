import type { FastifyRequest } from "fastify";
import { env } from "../../config/env.js";

const cookieName = env.NODE_ENV === "production" ? "__Host-tomato_session" : "tomato_session";

export function sessionCookie(token: string, seconds: number): string {
  return `${cookieName}=${token}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${env.NODE_ENV === "production" ? "; Secure" : ""}`;
}

export function readSessionCookie(request: FastifyRequest): string | undefined {
  const matches = (request.headers.cookie ?? "")
    .split(";")
    .map(part => part.trim())
    .filter(part => part.startsWith(cookieName + "="));
  if (matches.length !== 1) return;
  const value = matches[0].slice(cookieName.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : undefined;
}
