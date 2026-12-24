import { buildApp } from "./app.js";
import { pool } from "./config/database.js";
import { env } from "./config/env.js";
import { startDispatchOutboxWorker } from "./modules/dispatch/dispatchOutboxWorker.js";

async function start() {
  const app = await buildApp();
  let stopping = false;
  async function shutdown() {
    if (stopping) return;
    stopping = true;
    try {
      await app.close();
      await pool.end();
    } catch (error) {
      app.log.error(error);
      process.exitCode = 1;
    }
  }
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  try {
    startDispatchOutboxWorker(app);
    await app.listen({ port: env.PORT, host: "0.0.0.0" });
  } catch (error) {
    app.log.error(error);
    process.exitCode = 1;
    await shutdown();
  }
}

void start().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
