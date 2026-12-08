import { RedisClient } from "bun";
import type { Env } from "@/config/env";
import type { Logger } from "@/lib/logger";
import { withTimeout } from "@/lib/with-timeout";

export interface RedisHandle {
    client: RedisClient;
    ping: (timeoutMs?: number) => Promise<void>;
    close: () => void;
}

export function createRedis(env: Pick<Env, "REDIS_URL">, logger: Logger): RedisHandle {
    const client = new RedisClient(env.REDIS_URL, {
        connectionTimeout: 2000,
        enableOfflineQueue: false,
    });
    let closed = false;
    client.onclose = (error) => {
        if (!closed) logger.warn({ err: { message: error.message } }, "Redis connection lost");
    };

    async function pingOnce(): Promise<void> {
        if (closed) throw new Error("Redis client is closed");
        if (!client.connected) await withTimeout(client.connect(), 2000, "Redis connect");
        await client.ping();
    }

    return {
        client,
        async ping(timeoutMs = 2000) {
            await withTimeout(pingOnce(), timeoutMs, "Redis ping");
        },
        close() {
            if (closed) return;
            closed = true;
            client.close();
        },
    };
}
