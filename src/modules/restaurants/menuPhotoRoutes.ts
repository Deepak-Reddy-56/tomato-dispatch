import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { requireApplicationSession } from "../accounts/sessionService.js";
import { limitRequests } from "../../plugins/rateLimit.js";
import { IMAGE_TYPES, MAX_UPLOAD_BYTES } from "./photoEncoding.js";
import { saveMenuPhoto, deleteMenuPhoto, readMenuPhoto } from "./menuPhotoService.js";

const item = z.object({ id: z.string().uuid() });
const image = item.extend({ revision: z.string().uuid() });
export async function registerMenuPhotoRoutes(app: FastifyInstance) {
  // Encapsulate raw parsers so JSON and signed payment webhook handling are unchanged.
  await app.register(async media => {
    media.addContentTypeParser(IMAGE_TYPES, { parseAs: "buffer", bodyLimit: MAX_UPLOAD_BYTES }, (_req, body, done) => done(null, body));
    const guard = [media.requireRole("restaurant"), limitRequests("menu-photo", 10)];
    media.put("/api/portal/menu/:id/photo", {
      onRequest: guard,
      bodyLimit: MAX_UPLOAD_BYTES,
      schema: { tags: ["Application commerce"], security: [{ bearerAuth: [] }], description: "Upload a raw JPEG, PNG or WebP body (2 MiB max); store compressed WebP." },
    }, async request => {
      requireApplicationSession(request.user);
      return saveMenuPhoto(request.user.sub, item.parse(request.params).id, request.body as Buffer, request.headers["content-type"] ?? "");
    });
    media.delete("/api/portal/menu/:id/photo", { onRequest: guard, schema: { tags: ["Application commerce"], security: [{ bearerAuth: [] }] } }, async (request, reply) => {
      requireApplicationSession(request.user);
      await deleteMenuPhoto(request.user.sub, item.parse(request.params).id);
      return reply.code(204).send();
    });
    media.get("/api/media/menu/:id/:revision", { schema: { tags: ["Application commerce"], description: "Public, versioned WebP for an active item at an approved restaurant." } }, async (request, reply) => {
      const { id, revision } = image.parse(request.params);
      return reply.type("image/webp").header("X-Content-Type-Options", "nosniff").send(await readMenuPhoto(id, revision));
    });
  });
}
