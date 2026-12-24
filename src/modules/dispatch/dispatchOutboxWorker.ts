import type { FastifyInstance } from "fastify";
import { pruneStaleRiderLocations } from "../riders/riderLocationService.js";
import { dispatchReadyOrders } from "./dispatchOfferService.js";

const POLL_INTERVAL_MS = 1_000;

export function startDispatchOutboxWorker(app: FastifyInstance): void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let activeRun: Promise<void> | undefined;

  const schedule = () => {
    if (!stopped) {
      timer = setTimeout(run, POLL_INTERVAL_MS);
    }
  };

  const run = () => {
    activeRun = pruneStaleRiderLocations().then(dispatchReadyOrders)
      .then((offers) => {
        if (offers > 0) {
          app.log.info({ count: offers }, "Created rider dispatch offers");
        }
      })
      .catch((error: unknown) => {
        app.log.error({ err: error }, "Dispatch worker cycle failed");
      })
      .finally(() => {
        activeRun = undefined;
        schedule();
      });
  };

  app.addHook("preClose", async () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
    }
    await activeRun;
  });

  run();
}
