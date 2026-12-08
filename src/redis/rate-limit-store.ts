import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";

const KEY_PREFIX = "rate:http:";

const HIT = `
    local count = redis.call('INCR', KEYS[1])
    local ttl = redis.call('PTTL', KEYS[1])
    if ttl < 0 then
        redis.call('PEXPIRE', KEYS[1], ARGV[1])
        ttl = tonumber(ARGV[1])
    end
    return {count, ttl}
`;

interface RateLimitHit {
    count: number;
    resetMs: number;
}

export interface RateLimitStore {
    hit: (key: string, windowMs: number) => Promise<RateLimitHit>;
}

export function createRateLimitStore(client: RedisClient): RateLimitStore {
    async function hit(key: string, windowMs: number): Promise<RateLimitHit> {
        if (!client.connected) await withTimeout(client.connect(), 2000, "Redis connect");
        const redisKey = `${KEY_PREFIX}${key.slice(0, 160)}`;
        const reply: unknown = await client.send("EVAL", [HIT, "1", redisKey, String(windowMs)]);
        const [count, ttl] = Array.isArray(reply) ? reply.map(Number) : [];
        return {
            count: count ?? 1,
            resetMs: ttl !== undefined && ttl > 0 ? ttl : windowMs,
        };
    }

    return {
        hit: (key, windowMs) => withTimeout(hit(key, windowMs), 1000, "HTTP rate limit"),
    };
}
