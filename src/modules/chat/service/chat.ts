import { AppError } from "@/lib/errors";
import type { Room } from "@/modules/rooms/rooms.types";
import type { ChatCooldowns } from "@/modules/chat/repository/chat";
import type { ConfigService } from "@/modules/config/service/config";
import type { ChatMessageRepository, StoredChatMessage } from "@/modules/chat/repository/messages";

const HISTORY_SIZE = 80;

interface Deps {
    cooldowns: ChatCooldowns;
    config: ConfigService;
    messages?: ChatMessageRepository;
}

function stripControls(text: string): string {
    let out = "";
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        const keep = code === 9 || code === 10 || code === 13 || (code > 31 && code !== 127);
        if (keep) out += text.charAt(i);
    }
    return out;
}

export function createChatService({ cooldowns, config, messages }: Deps) {
    async function send(room: Room, playerId: string, name: string, raw: string) {
        const seat = room.seats.find((s) => s.playerId === playerId && s.kind === "human");
        if (!seat) throw AppError.forbidden("Take a seat to chat");
        const [maxLength, cooldownMs] = await Promise.all([
            config.get("chat.maxLength"),
            config.get("chat.cooldownMs"),
        ]);
        const text = stripControls(raw).trim().slice(0, maxLength);
        if (!text) throw new AppError(400, "VALIDATION_ERROR", "Type a message first");
        if (!(await cooldowns.take(room.code, playerId, cooldownMs)))
            throw new AppError(429, "RATE_LIMITED", "Wait a moment before the next message");
        const message = {
            seat: seat.seat,
            playerId,
            name: seat.name || name,
            text,
            at: new Date().toISOString(),
        };
        if (!messages) return message;
        try {
            const stored = await messages.append({
                roomCode: room.code,
                matchId: room.matchId,
                ...message,
            });
            return {
                id: stored.id,
                seat: stored.seat,
                playerId: stored.playerId,
                name: stored.name,
                text: stored.text,
                at: stored.at,
            };
        } catch {
            // Live delivery must not depend on durable storage.
            return message;
        }
    }

    async function history(roomCode: string): Promise<StoredChatMessage[]> {
        if (!messages) return [];
        return messages.recent(roomCode, HISTORY_SIZE);
    }

    return { send, history };
}

export type ChatService = ReturnType<typeof createChatService>;
