import { createHash } from "node:crypto";
import { z } from "zod";
import { env } from "../../config/env.js";
import { redisClient } from "../../config/redis.js";

const ROUTE_CACHE_TTL_SECONDS = 30;
const ROUTER_TIMEOUT_MS = 2_500;

const routeResponseSchema = z.object({
  code: z.string(),
  routes: z.array(
    z.object({
      duration: z.number().nonnegative(),
      distance: z.number().nonnegative(),
    }),
  ),
});

const cachedRouteSchema = z.object({
  durationSeconds: z.number().nonnegative(),
  distanceMeters: z.number().nonnegative(),
});

export type Coordinate = {
  latitude: number;
  longitude: number;
};

export type RoadRoute = {
  durationSeconds: number;
  distanceMeters: number;
};

function routeCacheKey(origin: Coordinate, destination: Coordinate): string {
  const coordinates = [
    env.ROUTING_BASE_URL,
    env.ROUTING_PROFILE,
    origin.latitude.toFixed(4),
    origin.longitude.toFixed(4),
    destination.latitude.toFixed(4),
    destination.longitude.toFixed(4),
  ].join(":");
  const digest = createHash("sha256").update(coordinates).digest("hex");
  return `routing:route:v1:${digest}`;
}

export async function getRoadRoute(
  origin: Coordinate,
  destination: Coordinate,
): Promise<RoadRoute | null> {
  if (!env.ROUTING_BASE_URL) {
    return null;
  }

  const cacheKey = routeCacheKey(origin, destination);
  const cachedRoute = await redisClient.get(cacheKey);
  if (cachedRoute) {
    return cachedRouteSchema.parse(JSON.parse(cachedRoute));
  }

  const baseUrl = env.ROUTING_BASE_URL.replace(/\/+$/, "");
  const url = new URL(
    `/route/v1/${env.ROUTING_PROFILE}/${origin.longitude},${origin.latitude};${destination.longitude},${destination.latitude}`,
    baseUrl,
  );
  url.searchParams.set("overview", "false");
  url.searchParams.set("steps", "false");

  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(ROUTER_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Routing service returned HTTP ${response.status}`);
  }

  const parsed = routeResponseSchema.parse(await response.json());
  if (parsed.code !== "Ok" || parsed.routes.length === 0) {
    return null;
  }

  const route = parsed.routes[0];
  const roadRoute = {
    durationSeconds: route.duration,
    distanceMeters: route.distance,
  };
  await redisClient.set(cacheKey, JSON.stringify(roadRoute), {
    EX: ROUTE_CACHE_TTL_SECONDS,
  });
  return roadRoute;
}
