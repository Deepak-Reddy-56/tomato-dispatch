import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";
import { env } from "../../config/env.js";
import { readSessionCookie } from "../accounts/sessionCookie.js";
import { roleForSessionToken } from "../accounts/sessionService.js";
import { Errors } from "../../utils/errors.js";

// This interface creates synthetic actors and uses the public evaluation
// payment secret; never enable it in a standard production environment.
export async function registerDemoRoutes(app: FastifyInstance) {
  // Root is always the application, even when evaluation hooks are disabled.
  app.get("/", { schema: { hide: true } }, (_request, reply) =>
    reply.header("Cache-Control", "no-store").redirect("/app/"));
  if (!env.ENABLE_EVAL_HOOKS) return;
  app.get("/live-demo/", { schema: { hide: true } }, (_request, reply) =>
    reply.header("Cache-Control", "no-store").redirect("/live-demo"));
  const assets = [
    { route: "/live-demo", file: "index.html", type: "text/html; charset=utf-8" },
    { route: "/demo/style.css", file: "style.css", type: "text/css; charset=utf-8" },
    { route: "/demo/app.js", file: "app.js", type: "text/javascript; charset=utf-8" },
    { route: "/demo/client.js", file: "client.js", type: "text/javascript; charset=utf-8" },
    { route: "/demo/demo-roads.js", file: "demo-roads.js", type: "text/javascript; charset=utf-8" },
    { route: "/demo/demo-roads-data.js", file: "demo-roads-data.js", type: "text/javascript; charset=utf-8" },
    { route: "/demo/route-map.js", file: "route-map.js", type: "text/javascript; charset=utf-8" },
    { route: "/demo/rider-marker.webp", file: "rider-marker.webp", type: "image/webp" },
    { route: "/demo/icon.png", file: "icon.png", type: "image/png" },
    { route: "/demo/preview.png", file: "preview.png", type: "image/png" },
  ] as const;
  for (const asset of assets) {
    // Read once; no client-controlled filesystem paths.
    const content = await readFile(new URL(`../../../public/${asset.file}`, import.meta.url));
    app.get(asset.route, { schema: { hide: true } }, async (request, reply) => {
      reply.header("Cache-Control", "no-store").header("Referrer-Policy", "no-referrer");
      const token = readSessionCookie(request);
      const role = token ? await roleForSessionToken(token) : undefined;
      if (!role) {
        if (asset.route === "/live-demo") return reply.redirect("/app/login");
        throw Errors.unauthorized("Administrator session required");
      }
      if (role !== "admin") throw Errors.forbidden("Administrator access required");
      return reply
        .header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        .header("X-Content-Type-Options", "nosniff").type(asset.type).send(content);
    });
  }
}
