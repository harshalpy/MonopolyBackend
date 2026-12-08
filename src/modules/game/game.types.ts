import type { GameState, EngineEvent } from "@/engine";
import type { RoomSettings } from "@/modules/rooms/rooms.types";
import type { BotLevelId } from "@/modules/config/config.registry";

export interface SeatMeta {
    seat: number;
    playerId: string | null;
    name: string;
    image: string | null;
    isBot: boolean;
    botLevel: BotLevelId;
    away: boolean;
    idleTurns: number;
    connected: boolean;
}

export interface MatchRecord {
    version: number;
    matchId: string;
    roomCode: string;
    state: GameState;
    seats: SeatMeta[];
    settings: RoomSettings;
    startedAt: number;
    clockEndsAt: number | null;
    timeUpDue: boolean;
    turnNumber: number;
    turnEndsAt: number | null;
    /** Leftover turn ms while a prompt is open; turnEndsAt is cleared until the ask ends. */
    turnRemainingMs: number | null;
    promptEndsAt: number | null;
    log?: LoggedEvent[];
}

export interface LoggedEvent {
    at: number;
    event: EngineEvent;
}

export type TimerKind = "turn" | "prompt" | "clock" | "bot" | "hold";

export interface Timer {
    matchId: string;
    kind: TimerKind;
    token: string;
}
