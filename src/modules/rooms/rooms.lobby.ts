import { AppError } from "@/lib/errors";
import type { Room, Seat, PublicRoom } from "./rooms.types";
import type { ConfigService } from "@/modules/config/service/config";

export async function lobbyOptions(config: ConfigService) {
    const [requireReady, emotes, cooldownMs] = await Promise.all([
        config.get("rooms.requireReady"),
        config.get("emotes.options"),
        config.get("emotes.cooldownMs"),
    ]);
    return { requireReady, emotes: { options: emotes, cooldownMs } };
}

export function publicSummary(room: Room): PublicRoom {
    const host = room.seats.find((s) => s.playerId === room.hostId);
    return {
        code: room.code,
        host: { name: host?.name ?? "Host", image: host?.image ?? null },
        seats: {
            taken: room.seats.length,
            max: room.settings.maxPlayers,
            bots: room.seats.filter((s) => s.kind === "bot").length,
        },
        timeLimit: room.settings.timeLimit,
        turnSeconds: room.settings.turnSeconds,
        teams: room.settings.teams,
        setsToWin: room.settings.setsToWin,
        cashToWin: room.settings.cashToWin,
        createdAt: room.createdAt,
    };
}

function listNames(names: readonly string[]) {
    if (names.length <= 1) return names.join("");
    return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

const humanSeats = (room: Room) =>
    room.seats.filter(
        (
            s
        ): s is Seat & {
            playerId: string;
        } => s.kind === "human" && !!s.playerId
    );

export function resetReady(room: Room) {
    for (const seat of room.seats) seat.ready = seat.kind === "bot";
    return room;
}

interface StartRules {
    minPlayers: number;
    requireReady: boolean;
}

export function assertStartable(room: Room, rules: StartRules) {
    if (room.seats.length < rules.minPlayers) {
        throw new AppError(409, "CONFLICT", "Add at least one more player or bot to start");
    }
    if (room.settings.teams && room.seats.length !== 4) {
        throw new AppError(409, "CONFLICT", "Teams 2v2 needs exactly 4 seats");
    }
    if (room.settings.teams && room.seats.filter((s) => s.team === 0).length !== 2) {
        throw new AppError(409, "CONFLICT", "Each team needs two players");
    }
    if (!rules.requireReady) return;
    const waiting = humanSeats(room).filter((s) => s.playerId !== room.hostId && !s.ready);
    if (waiting.length > 0) {
        throw new AppError(
            409,
            "PLAYERS_NOT_READY",
            `Waiting for ${listNames(waiting.map((s) => s.name))} to get ready`
        );
    }
}
