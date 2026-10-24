import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";
import type { BetterAuthRateLimitStorage } from "better-auth";

const KEY_PREFIX = "auth:rate-limit:";

const CONSUME = `
    local count = redis.call('INCR', KEYS[1])
    local ttl = redis.call('TTL', KEYS[1])
    if ttl < 0 then
        redis.call('EXPIRE', KEYS[1], ARGV[1])
        ttl = tonumber(ARGV[1])
    end
    return {count, ttl}
`;

export function redisRateLimitStorage(client: RedisClient): BetterAuthRateLimitStorage {
    async function consume(key: string, window: number, max: number) {
        if (!client.connected) await client.connect();
        const redisKey = `${KEY_PREFIX}${key.slice(0, 256)}`;
        const reply: unknown = await client.send("EVAL", [CONSUME, "1", redisKey, String(window)]);
        const [count, ttl] = Array.isArray(reply) ? reply.map(Number) : [1, window];
        if ((count ?? 1) <= max) return { allowed: true, retryAfter: null };
        return { allowed: false, retryAfter: ttl && ttl > 0 ? ttl : window };
    }

    return {
        consume: (key, { window, max }) =>
            withTimeout(consume(key, window, max), 2000, "Auth rate limit"),
    };
}
