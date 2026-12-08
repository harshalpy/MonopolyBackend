import type { BotLevelId, TimeLimitId } from "@/modules/config/config.registry";

export interface RoomSettings {
    maxPlayers: number;
    timeLimit: TimeLimitId;
    turnSeconds: number | null;
    responseSeconds: number;
    teams: boolean;
    setsToWin: number;
    cashToWin: number;
    visibility: "public" | "private";
}

export type RoomSettingsInput = {
    [K in keyof RoomSettings]?: RoomSettings[K] | undefined;
};

export interface Seat {
    seat: number;
    kind: "human" | "bot";
    playerId: string | null;
    name: string;
    image: string | null;
    botLevel: BotLevelId | null;
    ready: boolean;
    team?: 0 | 1;
}

export interface CoinTableStake {
    tier: string;
    format: string;
    entry: number;
    pot: number;
}

export interface Room {
    version: number;
    code: string;
    hostId: string;
    status: "lobby" | "playing" | "finished";
    settings: RoomSettings;
    seats: Seat[];
    matchId: string | null;
    createdAt: number;
    coinTable?: CoinTableStake;
}

export interface PublicRoom {
    code: string;
    host: {
        name: string;
        image: string | null;
    };
    seats: {
        taken: number;
        max: number;
        bots: number;
    };
    timeLimit: RoomSettings["timeLimit"];
    turnSeconds: number | null;
    teams: boolean;
    setsToWin: number;
    cashToWin: number;
    createdAt: number;
}

export interface RoomOptions {
    timeLimits: {
        options: readonly TimeLimitId[];
        default: TimeLimitId;
    };
    turnTimerSeconds: {
        options: readonly (number | null)[];
        default: number | null;
    };
    responseSeconds: {
        options: readonly number[];
        default: number;
    };
    playerCounts: {
        min: number;
        max: number;
    };
    setsToWin: {
        options: readonly number[];
        default: number;
    };
    cashToWin: {
        options: readonly number[];
        default: number;
    };
    botLevels: {
        options: readonly BotLevelId[];
        default: BotLevelId;
    };
    requireReady: boolean;
    emotes: {
        options: readonly string[];
        cooldownMs: number;
    };
}
