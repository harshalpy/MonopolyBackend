import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";

export interface ChatCooldowns {
    take: (code: string, playerId: string, cooldownMs: number) => Promise<boolean>;
}

export function createChatCooldowns(client: RedisClient): ChatCooldowns {
    return {
        async take(code, playerId, cooldownMs) {
            if (cooldownMs <= 0) return true;
            if (!client.connected) await client.connect();
            const key = `chat:cooldown:${code}:${playerId}`;
            const set: unknown = await withTimeout(
                client.send("SET", [key, "1", "PX", String(cooldownMs), "NX"]),
                2000,
                "Chat cooldown"
            );
            return set === "OK";
        },
    };
}
