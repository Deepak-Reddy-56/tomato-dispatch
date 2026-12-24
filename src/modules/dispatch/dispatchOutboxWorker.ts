import type { FastifyInstance } from "fastify";
import { performance } from "node:perf_hooks";
import { env } from "../../config/env.js";
import { pruneStaleRiderLocations } from "../riders/riderLocationService.js";
import { dispatchReadyOrders } from "./dispatchOfferService.js";

export interface DispatchCycle {
  durationMs: number;
  offers: number;
  failed: boolean;
}

export function startDispatchOutboxWorker(
  app: FastifyInstance,
  options: { onCycle?: (cycle: DispatchCycle) => void } = {},
): void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let activeRun: Promise<void> | undefined;

  const schedule = () => {
    if (!stopped) timer = setTimeout(run, env.DISPATCH_POLL_MS);
  };

  async function cycle() {
    const started = performance.now();
    let offers = 0;
    let failed = false;
    try {
      await pruneStaleRiderLocations();
      offers = await dispatchReadyOrders();
      if (offers) app.log.info({ count: offers }, "Created rider dispatch offers");
    } catch (error) {
      failed = true;
      app.log.error({ err: error }, "Dispatch worker cycle failed");
    } finally {
      try {
        options.onCycle?.({ durationMs: performance.now() - started, offers, failed });
      } catch (error) {
        app.log.warn({ err: error }, "Dispatch observer failed");
      }
    }
  }

  function run() {
    activeRun = cycle().finally(() => {
      activeRun = undefined;
      schedule();
    });
  }

  app.addHook("preClose", async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    await activeRun;
  });

  run();
}
