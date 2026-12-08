import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";

/** Assembled GET /me/bootstrap body (JSON-safe). */
export interface MeBootstrapPayload {
    wallet: {
        coins: number;
        shields: number;
        comeback: { available: boolean; coins: number; below: number };
    };
    rewards: {
        day: string;
        resetsAt: string;
        login: { coins: number; claimed: boolean };
        matches: {
            played: number;
            milestones: {
                matches: number;
                coins: number;
                claimed: boolean;
                ready: boolean;
            }[];
        };
        ready: number;
    };
}

export interface BootstrapCache {
    get: (userId: string) => Promise<MeBootstrapPayload | null>;
    set: (userId: string, value: MeBootstrapPayload) => Promise<void>;
    invalidate: (...userIds: string[]) => Promise<void>;
}

const KEY = (userId: string) => `me:bootstrap:${userId}`;

/** Short enough that daily match counts stay fresh; credit/claim still invalidate immediately. */
const BOOTSTRAP_CACHE_TTL_SECONDS = 8;

export function createBootstrapCache(
    client: RedisClient,
    ttlSeconds = BOOTSTRAP_CACHE_TTL_SECONDS
): BootstrapCache {
    async function ready() {
        if (!client.connected) await client.connect();
    }

    return {
        async get(userId) {
            try {
                await ready();
                const raw = await withTimeout(client.get(KEY(userId)), 500, "Bootstrap cache get");
                if (!raw) return null;
                return JSON.parse(raw) as MeBootstrapPayload;
            } catch {
                return null;
            }
        },
        async set(userId, value) {
            if (ttlSeconds <= 0) return;
            try {
                await ready();
                await withTimeout(
                    client.send("SET", [
                        KEY(userId),
                        JSON.stringify(value),
                        "EX",
                        String(ttlSeconds),
                    ]),
                    500,
                    "Bootstrap cache set"
                );
            } catch {
                /* miss on next read */
            }
        },
        async invalidate(...userIds) {
            const ids = [...new Set(userIds.filter(Boolean))];
            if (ids.length === 0) return;
            try {
                await ready();
                await withTimeout(
                    Promise.all(ids.map((id) => client.del(KEY(id)))),
                    500,
                    "Bootstrap cache invalidate"
                );
            } catch {
                /* TTL will expire */
            }
        },
    };
}

export function memoryBootstrapCache(ttlMs = BOOTSTRAP_CACHE_TTL_SECONDS * 1000): BootstrapCache {
    const rows = new Map<string, { at: number; value: MeBootstrapPayload }>();
    return {
        get(userId) {
            const row = rows.get(userId);
            if (!row) return Promise.resolve(null);
            if (Date.now() - row.at >= ttlMs) {
                rows.delete(userId);
                return Promise.resolve(null);
            }
            return Promise.resolve(row.value);
        },
        set(userId, value) {
            rows.set(userId, { at: Date.now(), value });
            return Promise.resolve();
        },
        invalidate(...userIds) {
            for (const id of userIds) rows.delete(id);
            return Promise.resolve();
        },
    };
}
