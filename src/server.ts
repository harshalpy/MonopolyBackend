import type { Server } from "node:http";

import { createApp } from "@/app";
import { createLogger } from "@/lib/logger";
import { createDatabase } from "@/db/client";
import { createRedis } from "@/redis/client";
import { EnvValidationError, loadEnv, type Env } from "@/config/env";

function readEnvOrExit(): Env {
    try {
        return loadEnv();
    } catch (error) {
        if (error instanceof EnvValidationError) {
            process.stderr.write(`${error.message}\n`);
            process.exit(1);
        }
        throw error;
    }
}

function closeServer(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => {
            if (error) reject(error);
            else resolve();
        });
        server.closeIdleConnections();
    });
}

function main(): void {
    const env = readEnvOrExit();
    const logger = createLogger(env);
    const database = createDatabase(env, logger);
    const redis = createRedis(env, logger);

    let shuttingDown = false;
    const app = createApp({
        env,
        logger,
        checkDatabase: () => database.ping(),
        checkRedis: () => redis.ping(),
        isShuttingDown: () => shuttingDown,
    });

    const server = app.listen(env.PORT, env.HOST, (error?: Error) => {
        if (error) {
            logger.fatal({ err: error }, "HTTP server failed to start");
            process.exit(1);
        }
        logger.info({ host: env.HOST, port: env.PORT }, "HTTP server listening");
    });

    async function shutdown(reason: string, exitCode = 0): Promise<void> {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info({ reason }, "Graceful shutdown started");

        const forceExit = setTimeout(() => {
            logger.error({ timeoutMs: env.SHUTDOWN_TIMEOUT_MS }, "Graceful shutdown timed out");
            process.exit(1);
        }, env.SHUTDOWN_TIMEOUT_MS);
        forceExit.unref();

        let finalExitCode = exitCode;
        try {
            await closeServer(server);
            logger.info("HTTP server closed");
            await database.close();
            logger.info("PostgreSQL pool closed");
            redis.close();
            logger.info("Redis connection closed");
        } catch (error) {
            logger.error({ err: error }, "Error during shutdown");
            finalExitCode = 1;
        }
        logger.flush();
        process.exit(finalExitCode);
    }

    process.once("SIGTERM", () => void shutdown("SIGTERM"));
    process.once("SIGINT", () => void shutdown("SIGINT"));
    process.on("unhandledRejection", (reason) => {
        logger.fatal({ err: reason }, "Unhandled promise rejection");
        void shutdown("unhandledRejection", 1);
    });
    process.on("uncaughtException", (error) => {
        logger.fatal({ err: error }, "Uncaught exception");
        void shutdown("uncaughtException", 1);
    });
}

main();
