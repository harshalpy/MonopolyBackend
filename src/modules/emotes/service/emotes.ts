import { AppError } from "@/lib/errors";
import type { Room } from "@/modules/rooms/rooms.types";
import type { ConfigService } from "@/modules/config/service/config";
import type { EmoteCooldowns } from "@/modules/emotes/repository/emotes";

interface Deps {
    cooldowns: EmoteCooldowns;
    config: ConfigService;
}

export function createEmoteService({ cooldowns, config }: Deps) {
    async function send(room: Room, playerId: string, emote: string) {
        const seat = room.seats.find((s) => s.playerId === playerId);
        if (!seat) throw AppError.forbidden("Take a seat to send emotes");
        const [options, cooldownMs] = await Promise.all([
            config.get("emotes.options"),
            config.get("emotes.cooldownMs"),
        ]);
        if (!options.includes(emote))
            throw new AppError(400, "VALIDATION_ERROR", "Pick an emote from the list");
        if (!(await cooldowns.take(room.code, playerId, cooldownMs)))
            throw new AppError(429, "RATE_LIMITED", "Wait a moment before the next emote");
        return { seat: seat.seat, emote };
    }

    return { send };
}

export type EmoteService = ReturnType<typeof createEmoteService>;
