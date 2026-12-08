import type { Logger } from "@/lib/logger";
import { Router, type RequestHandler } from "express";

type CheckStatus = "ok" | "error";

interface HealthResponse {
    status: "ok" | "degraded" | "shutting_down";
    database: CheckStatus;
    redis: CheckStatus;
    gateway: CheckStatus;
}

export interface HealthDependencies {
    checkDatabase: () => Promise<void>;
    checkRedis: () => Promise<void>;
    checkGateway: () => Promise<void>;
    isShuttingDown: () => boolean;
}

async function probe(name: string, check: () => Promise<void>, log: Logger): Promise<CheckStatus> {
    try {
        await check();
        return "ok";
    } catch (error) {
        const message = error instanceof Error ? error.message : "unknown error";
        log.warn({ check: name, err: { message } }, "Health check failed");
        return "error";
    }
}

function overallStatus(response: Omit<HealthResponse, "status">, shuttingDown: boolean) {
    if (shuttingDown) return "shutting_down";
    const healthy = Object.values(response).every((check) => check === "ok");
    return healthy ? "ok" : "degraded";
}

export function healthRouter({
    checkDatabase,
    checkRedis,
    checkGateway,
    isShuttingDown,
}: HealthDependencies): Router {
    const router = Router();

    router.get("/livez", (_req, res) => {
        const shuttingDown = isShuttingDown();
        res.set("Cache-Control", "no-store")
            .status(shuttingDown ? 503 : 200)
            .json({ status: shuttingDown ? "shutting_down" : "ok" });
    });

    const deep: RequestHandler = async (req, res) => {
        const [database, redis, gateway] = await Promise.all([
            probe("database", checkDatabase, req.log),
            probe("redis", checkRedis, req.log),
            probe("gateway", checkGateway, req.log),
        ]);
        const status = overallStatus({ database, redis, gateway }, isShuttingDown());
        const body: HealthResponse = { status, database, redis, gateway };
        res.set("Cache-Control", "no-store")
            .status(status === "ok" ? 200 : 503)
            .json(body);
    };

    router.get("/readyz", deep);
    // Deep probe - keep for dashboards; prefer /livez for load balancers.
    router.get("/health", deep);
    return router;
}
