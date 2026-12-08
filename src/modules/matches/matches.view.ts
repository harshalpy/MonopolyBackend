import { z } from "zod";
import { AppError } from "@/lib/errors";
import type { MatchRow, PlayerRow } from "@/modules/matches/repository/matches";

type MatchKind = "coinTable" | "publicRoom" | "privateRoom";

interface MatchPlayer {
    seat: number;
    playerId: string | null;
    name: string;
    isBot: boolean;
    team: 0 | 1 | null;
    won: boolean;
    place: number;
    netWorth: number;
    completeSets: number;
}

interface MatchPlayerStats extends MatchPlayer {
    bank: number;
    steals: number;
    vetoes: number;
    collected: number;
}

export interface MatchSummary {
    id: string;
    roomCode: string;
    kind: MatchKind;
    teams: boolean;
    winReason: "goal" | "timeUp";
    startedAt: string;
    finishedAt: string;
    durationSeconds: number;
    turns: number;
    you: {
        seat: number;
        won: boolean;
        place: number;
    };
    coinTable: {
        entry: number;
        net: number;
    } | null;
    players: MatchPlayer[];
}

export interface MatchDetail extends Omit<MatchSummary, "players"> {
    settings: StoredSettings;
    players: MatchPlayerStats[];
}

const storedSettings = z.object({
    maxPlayers: z.number().int().nullable().catch(null),
    timeLimit: z.enum(["10m", "15m", "untilWin"]).nullable().catch(null),
    turnSeconds: z.number().int().nullable().catch(null),
    responseSeconds: z.number().int().nullable().catch(null),
    setsToWin: z.number().int().nullable().catch(null),
    cashToWin: z.number().int().nullable().catch(null),
    teams: z.boolean().catch(false),
    visibility: z.enum(["public", "private"]).catch("private"),
});

type StoredSettings = z.infer<typeof storedSettings>;

function settingsOf(row: MatchRow): StoredSettings {
    const parsed = storedSettings.safeParse(row.settings);
    return parsed.success ? parsed.data : storedSettings.parse({});
}

export function teamSeats(teams: boolean, seats: number): number[] | null {
    return teams && seats === 4 ? [0, 1, 0, 1] : null;
}

const ahead = (a: PlayerRow, b: PlayerRow) =>
    a.netWorth > b.netWorth ||
    (a.netWorth === b.netWorth &&
        (a.completeSets > b.completeSets ||
            (a.completeSets === b.completeSets && a.bank > b.bank)));

function placeOf(player: PlayerRow, players: readonly PlayerRow[]): number {
    if (player.won) return 1;
    const winners = players.filter((p) => p.won).length;
    return 1 + winners + players.filter((p) => !p.won && ahead(p, player)).length;
}

function playerOf(
    row: PlayerRow,
    players: readonly PlayerRow[],
    teams: number[] | null
): MatchPlayer {
    const team = teams?.[row.seat];
    return {
        seat: row.seat,
        playerId: row.isBot ? null : row.userId,
        name: row.displayName,
        isBot: row.isBot,
        team: team === 0 || team === 1 ? team : null,
        won: row.won,
        place: placeOf(row, players),
        netWorth: row.netWorth,
        completeSets: row.completeSets,
    };
}

function kindOf(row: MatchRow, settings: StoredSettings): MatchKind {
    if (row.coins) return "coinTable";
    return settings.visibility === "public" ? "publicRoom" : "privateRoom";
}

function header(row: MatchRow, userId: string) {
    const settings = settingsOf(row);
    const teams = teamSeats(settings.teams, row.players.length);
    const me = row.players.find((p) => p.userId === userId);
    if (!me) throw AppError.notFound("Match not found");
    return {
        settings,
        teams,
        summary: {
            id: row.id,
            roomCode: row.roomCode,
            kind: kindOf(row, settings),
            teams: teams !== null,
            winReason: row.reason === "timeUp" ? ("timeUp" as const) : ("goal" as const),
            startedAt: row.startedAt.toISOString(),
            finishedAt: row.endedAt.toISOString(),
            durationSeconds: Math.max(
                0,
                Math.round((row.endedAt.getTime() - row.startedAt.getTime()) / 1000)
            ),
            turns: row.turns,
            you: { seat: me.seat, won: me.won, place: placeOf(me, row.players) },
            coinTable: row.coins,
        },
    };
}

export function summaryOf(row: MatchRow, userId: string): MatchSummary {
    const { summary, teams } = header(row, userId);
    return { ...summary, players: row.players.map((p) => playerOf(p, row.players, teams)) };
}

export function detailOf(row: MatchRow, userId: string): MatchDetail {
    const { summary, teams, settings } = header(row, userId);
    return {
        ...summary,
        settings,
        players: row.players.map((p) => ({
            ...playerOf(p, row.players, teams),
            bank: p.bank,
            steals: p.steals,
            vetoes: p.vetoes,
            collected: p.collected,
        })),
    };
}
