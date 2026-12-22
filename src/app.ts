
import Fastify from "fastify";
import swagger from "@fastify/swagger";
import swaggerUI from "@fastify/swagger-ui";

export async function buildApp() {
    const app = Fastify({
        logger: true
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
            ]
        }
    });

    await app.register(swaggerUI, {
        routePrefix: "/docs"
    });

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

    return app;
}
