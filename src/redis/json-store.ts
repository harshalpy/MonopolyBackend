import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";

const COMPARE_AND_SET = `
    local current = redis.call('GET', KEYS[1])
    local expected = tonumber(ARGV[1])
    if current then
    if cjson.decode(current).version ~= expected then return 0 end
    elseif expected ~= -1 then
    return 0
    end
    redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
    if KEYS[2] then
    if expected == -1 then redis.call('DEL', KEYS[2]) end
    for i = 4, #ARGV, 1000 do
    redis.call('RPUSH', KEYS[2], unpack(ARGV, i, math.min(i + 999, #ARGV)))
    end
    redis.call('EXPIRE', KEYS[2], ARGV[3])
    end
    return 1
`;

export interface Versioned {
    version: number;
}

interface ListAppend {
    key: string;
    items: string[];
}

export interface JsonStore {
    get: <T extends Versioned>(key: string) => Promise<T | null>;
    compareAndSet: (
        key: string,
        expected: number,
        value: Versioned,
        options: {
            ttlSeconds: number;
            append?: ListAppend;
        }
    ) => Promise<boolean>;
    list: (key: string) => Promise<string[]>;
    remove: (key: string) => Promise<void>;
}

export function createJsonStore(client: RedisClient): JsonStore {
    const ready = async () => {
        if (!client.connected) await client.connect();
    };
    return {
        async get<T extends Versioned>(key: string) {
            await ready();
            const raw = await withTimeout(client.get(key), 2000, "Redis get");
            return raw ? (JSON.parse(raw) as T) : null;
        },
        async compareAndSet(key, expected, value, { ttlSeconds, append }) {
            await ready();
            const keys = append ? ["2", key, append.key] : ["1", key];
            const args = [
                COMPARE_AND_SET,
                ...keys,
                String(expected),
                JSON.stringify(value),
                String(ttlSeconds),
                ...(append?.items ?? []),
            ];
            const result: unknown = await withTimeout(
                client.send("EVAL", args),
                2000,
                "Redis compare-and-set"
            );
            return result === 1;
        },
        async list(key) {
            await ready();
            const items: unknown = await withTimeout(
                client.send("LRANGE", [key, "0", "-1"]),
                5000,
                "Redis list read"
            );
            return Array.isArray(items) ? items.map(String) : [];
        },
        async remove(key) {
            await ready();
            await client.del(key);
        },
    };
}
