import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";

export interface VoicePeer {
    playerId: string;
    seat: number;
    muted: boolean;
}

export interface VoiceRoster {
    list: (code: string) => Promise<VoicePeer[]>;
    join: (code: string, peer: VoicePeer) => Promise<VoicePeer[]>;
    leave: (code: string, playerId: string) => Promise<VoicePeer[]>;
    mute: (code: string, playerId: string, muted: boolean) => Promise<VoicePeer[] | null>;
    clear: (code: string) => Promise<void>;
}

const KEY = (code: string) => `voice:room:${code}`;
const TTL_SECONDS = 4 * 60 * 60;

export function createVoiceRoster(client: RedisClient): VoiceRoster {
    async function ready() {
        if (!client.connected) await client.connect();
    }

    async function read(code: string): Promise<VoicePeer[]> {
        await ready();
        const raw: unknown = await withTimeout(
            client.send("HGETALL", [KEY(code)]),
            2000,
            "Voice roster read"
        );
        const peers: VoicePeer[] = [];
        const push = (value: unknown) => {
            if (typeof value !== "string") return;
            try {
                peers.push(JSON.parse(value) as VoicePeer);
            } catch {
                /* skip bad row */
            }
        };
        if (Array.isArray(raw)) {
            for (let i = 1; i < raw.length; i += 2) push(raw[i]);
        } else if (raw && typeof raw === "object") {
            for (const value of Object.values(raw as Record<string, unknown>)) push(value);
        }
        return peers.sort((a, b) => a.seat - b.seat);
    }

    async function write(code: string, peer: VoicePeer) {
        await ready();
        const key = KEY(code);
        await withTimeout(
            client.send("HSET", [key, peer.playerId, JSON.stringify(peer)]),
            2000,
            "Voice roster write"
        );
        await withTimeout(client.send("EXPIRE", [key, String(TTL_SECONDS)]), 2000, "Voice TTL");
    }

    return {
        list: read,
        async join(code, peer) {
            await write(code, peer);
            return read(code);
        },
        async leave(code, playerId) {
            await ready();
            await withTimeout(client.send("HDEL", [KEY(code), playerId]), 2000, "Voice leave");
            return read(code);
        },
        async mute(code, playerId, muted) {
            await ready();
            const raw: unknown = await withTimeout(
                client.send("HGET", [KEY(code), playerId]),
                2000,
                "Voice mute read"
            );
            if (typeof raw !== "string") return null;
            const peer = { ...(JSON.parse(raw) as VoicePeer), muted };
            await write(code, peer);
            return read(code);
        },
        async clear(code) {
            await ready();
            await withTimeout(client.send("DEL", [KEY(code)]), 2000, "Voice clear");
        },
    };
}
