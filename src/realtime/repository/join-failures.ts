import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";

const WINDOW_SECONDS = 60;

const key = (playerId: string) => `realtime:join-failures:${playerId.slice(0, 64)}`;

const RECORD = `
    local count = redis.call('INCR', KEYS[1])
    if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
    return count
`;

export interface JoinFailureRepository {
    count: (playerId: string) => Promise<number>;
    record: (playerId: string) => Promise<void>;
}

export function createJoinFailureRepository(client: RedisClient): JoinFailureRepository {
    const ready = async () => {
        if (!client.connected) await client.connect();
    };
    return {
        async count(playerId) {
            await ready();
            const raw = await withTimeout(client.get(key(playerId)), 2000, "Join failures read");
            return Number(raw ?? 0);
        },
        async record(playerId) {
            await ready();
            await withTimeout(
                client.send("EVAL", [RECORD, "1", key(playerId), String(WINDOW_SECONDS)]),
                2000,
                "Join failures write"
            );
        },
    };
}
