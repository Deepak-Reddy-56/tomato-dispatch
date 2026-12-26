import { registerAssistantRoutes } from "./modules/assistant/assistantRoutes.js";
import { registerMenuPhotoRoutes } from "./modules/restaurants/menuPhotoRoutes.js";

import { env } from "./config/env.js";
import Fastify from "fastify";
import fastifyRawBody from "fastify-raw-body";
import swagger from "@fastify/swagger";
import swaggerUI from "@fastify/swagger-ui";
import { registerAuth } from "./plugins/auth.js";
import { registerErrorHandler } from "./plugins/errorHandler.js";
import { registerOrderRoutes } from "./modules/orders/orderRoutes.js";
import { registerDeliveryHandoffRoutes } from "./modules/orders/deliveryHandoffRoutes.js";
import { registerOrderTrackingRoutes } from "./modules/orders/orderTrackingRoutes.js";
import { registerPaymentRoutes } from "./modules/payments/paymentRoutes.js";
import { pool } from "./config/database.js";
import { redisClient, connectRedis } from "./config/redis.js";
import { registerRiderRoutes } from "./modules/riders/riderRoutes.js";
import { registerRiderOfferRoutes } from "./modules/riders/riderOfferRoutes.js";
import { registerRestaurantCommerceRoutes } from "./modules/restaurants/restaurantCommerceRoutes.js";
import { registerRestaurantRoutes } from "./modules/restaurants/restaurantRoutes.js";
import { registerSupportRoutes } from "./modules/support/supportRoutes.js";
import { registerDemoRoutes } from "./modules/demo/demoRoutes.js";
import { registerAccountRoutes } from "./modules/accounts/accountRoutes.js";
import { registerPortalRoutes } from "./modules/portal/portalRoutes.js";
import { registerEvalRoutes } from "./modules/eval/evalRoutes.js";


export async function buildApp(options: { logger?: boolean } = {}) {
    const app = Fastify({
        trustProxy: env.TRUST_PROXY_HOPS === 1 ? (_address: string, hop: number) => hop === 0 : false,
        logger: options.logger === false ? false : { redact: ["req.headers.authorization", "req.headers.x-signature", "req.headers.cookie", "res.headers.set-cookie"] }
    });

    // Order, rider and token responses must not be stored in browser/proxy caches.
    // SSE writes its own headers after hijacking the reply.
    app.addHook("onSend", async (request, reply, payload) => {
        if (request.url.startsWith("/api/")) reply.header("Cache-Control", "no-store");
        return payload;
    });

    registerErrorHandler(app);
    await registerAuth(app);
    await connectRedis(app);
    await app.register(fastifyRawBody, {
        global: false,
        encoding: false,
        runFirst: true,
    });

    // OpenAPI configuration
    await app.register(swagger, {
        openapi: {
            info: {
                title: "Tomato Dispatch API",
                description: "Backend API for real-time food delivery dispatch",
                version: "1.0.0"
            },
            tags: [
                { name: "Health", description: "Server health checks" },
                { name: "Orders", description: "Order management" },
                { name: "Riders", description: "Rider management" }
            ],

            components: {
                securitySchemes: {
                bearerAuth: {
                type: "http",
                scheme: "bearer",
                bearerFormat: "JWT",
            },
        },
    },
        }
    });

    await app.register(swaggerUI, {
        routePrefix: "/docs"
    });

    await registerAccountRoutes(app);
    await registerPortalRoutes(app);
    await registerOrderRoutes(app);
    await registerDeliveryHandoffRoutes(app);
    await registerOrderTrackingRoutes(app);
    await registerPaymentRoutes(app);
    await registerRiderRoutes(app);
    await registerRiderOfferRoutes(app);
    await registerRestaurantRoutes(app);
    await registerRestaurantCommerceRoutes(app);
    await registerMenuPhotoRoutes(app);
    await registerEvalRoutes(app);
    await registerDemoRoutes(app);
    await registerSupportRoutes(app);
    await registerAssistantRoutes(app);

    // Health check
    app.get("/health", {
        schema: {
            tags: ["Health"],
            response: {
                200: {
                    type: "object",
                    properties: {
                        status: { type: "string" },
                        service: { type: "string" }
                    }
                }
            }
        }
    }, async () => {
        return {
            status: "ok",
            service: "tomato-dispatch"
        };
    });


    app.get("/ready", { schema: { tags: ["Health"] } }, async (_request, reply) => {
        try {
            if (!redisClient.isReady) throw new Error("Redis is not ready");
            await Promise.all([pool.query("SELECT 1"), redisClient.ping()]);
            return { status: "ready" };
        } catch {
            return reply.code(503).send({ error: { code: "NOT_READY", message: "Dependencies unavailable" } });
        }
    });

    return app;
}
