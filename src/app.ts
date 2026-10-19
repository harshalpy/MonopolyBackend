import cors from "cors";
import helmet from "helmet";
import express, { type Express } from "express";

import type { Env } from "@/config/env";
import type { Logger } from "@/lib/logger";
import { requestLogger } from "@/middleware/request-logger";
import { healthRouter, type HealthDependencies } from "@/routes/health";
import { errorHandler, notFoundHandler } from "@/middleware/error-handler";

export interface AppDependencies extends Omit<HealthDependencies, "isShuttingDown"> {
    env: Pick<Env, "CORS_ORIGINS">;
    logger: Logger;
    isShuttingDown?: () => boolean;
}

export function createApp({
    env,
    logger,
    checkDatabase,
    checkRedis,
    isShuttingDown = () => false,
}: AppDependencies): Express {
    const app = express();

    app.disable("x-powered-by");
    app.use(requestLogger(logger));
    app.use(helmet());
    app.use(
        cors({
            origin: env.CORS_ORIGINS,
            methods: ["GET", "HEAD"],
            allowedHeaders: ["Content-Type", "X-Request-Id"],
            exposedHeaders: ["X-Request-Id"],
            maxAge: 600,
        })
    );

    app.use(healthRouter({ checkDatabase, checkRedis, isShuttingDown }));

    app.use(notFoundHandler);
    app.use(errorHandler);

    return app;
}
