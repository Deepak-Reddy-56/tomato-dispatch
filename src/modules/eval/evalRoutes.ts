import { limitRequests } from "../../plugins/rateLimit.js";
import type { FastifyInstance } from "fastify";
import { getSurgeSample } from "../dispatch/surgeService.js";
import { env } from "../../config/env.js";
import { createEvalActors } from "./evalService.js";
import { evalActorsSchema } from "./evalSchema.js";

export async function registerEvalRoutes(app: FastifyInstance): Promise<void> {
  if (!env.ENABLE_EVAL_HOOKS) {
    return;
  }

  app.log.warn("Evaluation actor-creation hook is enabled");

  // Isolated synthetic evaluation only. Aggregate sampled demand, not order IDs,
  // exact coordinates, rider identities or public production telemetry.
  app.get("/api/eval/dispatch-policy", {
    schema: { tags: ["Evaluation"] },
  }, async () => ({ route_batching: env.ENABLE_ROUTE_BATCHING,
    surge_dispatch: env.ENABLE_SURGE_DISPATCH, surge_sample: getSurgeSample() }));

  app.post(
    "/api/eval/actors",
    {
      preHandler: limitRequests("eval", 10),
      schema: {
        body: {
          type: "object",
          required: [
            "riders",
            "restaurants",
            "customers",
            "near",
            "rider_capacity",
          ],
          additionalProperties: false,
          properties: {
            riders: { type: "integer", minimum: 0, maximum: 1000 },
            restaurants: { type: "integer", minimum: 0, maximum: 1000 },
            customers: { type: "integer", minimum: 0, maximum: 1000 },
            near: {
              type: "object",
              required: ["lat", "lng"],
              additionalProperties: false,
              properties: {
                lat: { type: "number", minimum: -85.05112878, maximum: 85.05112878 },
                lng: { type: "number", minimum: -180, maximum: 180 },
              },
            },
            rider_capacity: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
      },
    },
    async (request) => {
      const input = evalActorsSchema.parse(request.body);
      return createEvalActors(app, input);
    },
  );
}
