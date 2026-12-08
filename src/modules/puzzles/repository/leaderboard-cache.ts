import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";

interface CachedLeaderboardRow {
    userId: string;
    name: string;
    image: string | null;
    attempts: number;
    ms: number;
    coins: number;
}

interface CachedLeaderboard {
    limit: number;
    solvers: number;
    rows: CachedLeaderboardRow[];
}

export interface LeaderboardCache {
    get: (day: string) => Promise<CachedLeaderboard | null>;
    set: (day: string, value: CachedLeaderboard) => Promise<void>;
    invalidate: (day: string) => Promise<void>;
}

const KEY = (day: string) => `daily:board:${day}`;

/** Public board changes only on solves; short TTL keeps counts fresh without a round-trip every hub load. */
const LEADERBOARD_CACHE_TTL_SECONDS = 20;

export function createLeaderboardCache(
    client: RedisClient,
    ttlSeconds = LEADERBOARD_CACHE_TTL_SECONDS
): LeaderboardCache {
    async function ready() {
        if (!client.connected) await client.connect();
    }

    return {
        async get(day) {
            try {
                await ready();
                const raw = await withTimeout(client.get(KEY(day)), 500, "Daily board cache get");
                if (!raw) return null;
                return JSON.parse(raw) as CachedLeaderboard;
            } catch {
                return null;
            }
        },
        async set(day, value) {
            if (ttlSeconds <= 0) return;
            try {
                await ready();
                await withTimeout(
                    client.send("SET", [KEY(day), JSON.stringify(value), "EX", String(ttlSeconds)]),
                    500,
                    "Daily board cache set"
                );
            } catch {
                /* miss on next read */
            }
        },
        async invalidate(day) {
            try {
                await ready();
                await withTimeout(client.del(KEY(day)), 500, "Daily board cache invalidate");
            } catch {
                /* TTL will expire */
            }
        },
    };
}
