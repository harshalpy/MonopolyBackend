import { AppError } from "@/lib/errors";
import type { Room } from "@/modules/rooms/rooms.types";
import type { VoicePeer, VoiceRoster } from "@/modules/voice/repository/voice";

export type VoiceSignalData =
    | { kind: "offer"; sdp: string }
    | { kind: "answer"; sdp: string }
    | { kind: "ice"; candidate: string }
    | { kind: "bye" };

interface Deps {
    roster: VoiceRoster;
}

export function createVoiceService({ roster }: Deps) {
    function humanSeat(room: Room, playerId: string) {
        const seat = room.seats.find((s) => s.playerId === playerId && s.kind === "human");
        if (!seat) throw AppError.forbidden("Take a seat to use voice");
        return seat;
    }

    async function join(room: Room, playerId: string) {
        const seat = humanSeat(room, playerId);
        const peers = await roster.join(room.code, {
            playerId,
            seat: seat.seat,
            muted: false,
        });
        return { peers, you: { playerId, seat: seat.seat, muted: false } satisfies VoicePeer };
    }

    async function leave(room: Room, playerId: string) {
        humanSeat(room, playerId);
        return roster.leave(room.code, playerId);
    }

    async function mute(room: Room, playerId: string, muted: boolean) {
        humanSeat(room, playerId);
        const peers = await roster.mute(room.code, playerId, muted);
        if (!peers) throw AppError.conflict("Join voice before muting");
        return peers;
    }

    async function signal(
        room: Room,
        fromPlayerId: string,
        toPlayerId: string,
        data: VoiceSignalData
    ) {
        const from = humanSeat(room, fromPlayerId);
        if (fromPlayerId === toPlayerId)
            throw new AppError(400, "VALIDATION_ERROR", "Can't signal yourself");
        const target = room.seats.find((s) => s.playerId === toPlayerId && s.kind === "human");
        if (!target) throw AppError.notFound("That player isn't at the table");
        const peers = await roster.list(room.code);
        if (!peers.some((p) => p.playerId === fromPlayerId))
            throw AppError.conflict("Join voice before signaling");
        if (!peers.some((p) => p.playerId === toPlayerId))
            throw AppError.conflict("That player isn't on voice");
        return {
            fromPlayerId,
            fromSeat: from.seat,
            toPlayerId,
            data,
        };
    }

    return { join, leave, mute, signal, list: (code: string) => roster.list(code) };
}

export type VoiceService = ReturnType<typeof createVoiceService>;
