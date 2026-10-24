import type { RedisClient } from "bun";
import { createHash } from "node:crypto";
import { withTimeout } from "@/lib/with-timeout";

const WINDOW_SECONDS = 60 * 60;

const HIT = `
    local count = redis.call('INCR', KEYS[1])
    if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
    return count
`;

export interface ResetCounter {
    hit: (email: string) => Promise<number>;
}

export function createResetCounter(client: RedisClient): ResetCounter {
    return {
        async hit(email) {
            if (!client.connected) await client.connect();
            const digest = createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
            const reply: unknown = await withTimeout(
                client.send("EVAL", [HIT, "1", `auth:reset:${digest}`, String(WINDOW_SECONDS)]),
                2000,
                "Password reset cap"
            );
            return Number(reply);
        },
    };
}
