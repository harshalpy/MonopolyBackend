import { Router } from "express";

import type { Logger } from "@/lib/logger";

type CheckStatus = "ok" | "error";

interface HealthResponse {
    status: "ok" | "degraded" | "shutting_down";
    database: CheckStatus;
    redis: CheckStatus;
}

export interface HealthDependencies {
    checkDatabase: () => Promise<void>;
    checkRedis: () => Promise<void>;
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
    return response.database === "ok" && response.redis === "ok" ? "ok" : "degraded";
}

export function healthRouter({
    checkDatabase,
    checkRedis,
    isShuttingDown,
}: HealthDependencies): Router {
    const router = Router();

    router.get("/health", async (req, res) => {
        const [database, redis] = await Promise.all([
            probe("database", checkDatabase, req.log),
            probe("redis", checkRedis, req.log),
        ]);
        const status = overallStatus({ database, redis }, isShuttingDown());
        const body: HealthResponse = { status, database, redis };

        res.set("Cache-Control", "no-store")
            .status(status === "ok" ? 200 : 503)
            .json(body);
    });

    return router;
}
