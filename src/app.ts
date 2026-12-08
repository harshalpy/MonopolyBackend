import cors from "cors";
import helmet from "helmet";
import type { Env } from "@/config/env";
import type { Logger } from "@/lib/logger";
import express, { type Express } from "express";
import { originCheck } from "@/middleware/origin-check";
import { requestLogger } from "@/middleware/request-logger";
import { v1Router, type V1Dependencies } from "@/routes/v1";
import { healthRouter, type HealthDependencies } from "@/routes/health";
import { errorHandler, notFoundHandler } from "@/middleware/error-handler";
import { rateLimiter, type RateLimitDependencies } from "@/middleware/rate-limit";
import { clientIp, clientIpMode, trustProxySetting } from "@/middleware/client-ip";

export interface AppDependencies
    extends Omit<HealthDependencies, "isShuttingDown" | "checkGateway">, V1Dependencies {
    env: Pick<Env, "CORS_ORIGINS" | "TRUST_PROXY_HOPS" | "TRUSTED_PROXY_CIDRS" | "AUTH_IP_HEADER">;
    logger: Logger;
    rateLimit?: RateLimitDependencies;
    checkGateway?: () => Promise<void>;
    isShuttingDown?: () => boolean;
}

const noGateway = () => Promise.reject(new Error("No WebSocket gateway in this process"));

export function createApp({
    env,
    logger,
    checkDatabase,
    checkRedis,
    checkGateway = noGateway,
    handleAuthRequest,
    socialProviders,
    isShuttingDown = () => false,
    rateLimit,
    ...features
}: AppDependencies): Express {
    const app = express();
    app.disable("x-powered-by");
    app.set("trust proxy", trustProxySetting(env));
    app.use(clientIp(clientIpMode(env)));
    app.use(requestLogger(logger));
    app.use(helmet());
    app.use(
        cors({
            origin: env.CORS_ORIGINS,
            credentials: true,
            methods: ["GET", "HEAD", "POST", "PUT", "DELETE"],
            allowedHeaders: ["Content-Type", "X-Request-Id"],
            exposedHeaders: ["X-Request-Id", "Retry-After"],
            maxAge: 600,
        })
    );
    app.use(originCheck(env.CORS_ORIGINS));
    app.use(healthRouter({ checkDatabase, checkRedis, checkGateway, isShuttingDown }));
    if (rateLimit) app.use(rateLimiter(rateLimit));
    app.use(v1Router({ handleAuthRequest, socialProviders, ...features }));
    app.use(notFoundHandler);
    app.use(errorHandler);
    return app;
}
