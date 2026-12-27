import type { FastifyInstance } from "fastify";
import { readFile } from "node:fs/promises";
import { env } from "../../config/env.js";

// This interface creates synthetic actors and uses the public evaluation
// payment secret; never enable it in a standard production environment.
export async function registerDemoRoutes(app: FastifyInstance) {
  if (!env.ENABLE_EVAL_HOOKS) return;
  const assets = [
    { route: "/", file: "index.html", type: "text/html; charset=utf-8" },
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
    app.get(asset.route, { schema: { hide: true } }, async (_request, reply) =>
      reply.header("Cache-Control", "no-store")
        .header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: https://tile.openstreetmap.org; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
        .header("X-Content-Type-Options", "nosniff").type(asset.type).send(content));
  }
}
