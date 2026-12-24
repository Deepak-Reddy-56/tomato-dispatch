
import { buildApp } from "./app.js";
import { env } from "./config/env.js";
import { startDispatchOutboxWorker } from "./modules/dispatch/dispatchOutboxWorker.js";

const start = async () => {
    const app = await buildApp();

    try {
        startDispatchOutboxWorker(app);
        await app.listen({
            port: env.PORT,
            host: "0.0.0.0"
        });
    } catch (error) {
        app.log.error(error);
        process.exit(1);
    }
};

start();
