import type { Database } from "@/db/client";
import { withUser, type Tx } from "@/db/context";
import { withTimeout } from "@/lib/with-timeout";
import { eq, and, sql, desc, inArray } from "drizzle-orm";
import { matches, matchEvents, matchPlayers, currencyLedger } from "@/db/schema";

export interface PlayerRow {
    seat: number;
    userId: string | null;
    displayName: string;
    isBot: boolean;
    won: boolean;
    netWorth: number;
    completeSets: number;
    bank: number;
    steals: number;
    vetoes: number;
    collected: number;
}

interface CoinRow {
    entry: number;
    net: number;
}

export interface MatchRow {
    id: string;
    roomCode: string;
    reason: string;
    settings: unknown;
    turns: number;
    startedAt: Date;
    endedAt: Date;
    players: PlayerRow[];
    coins: CoinRow | null;
}

export interface EventRow {
    seq: number;
    type: string;
    payload: unknown;
    at: Date;
}

export interface MatchCursor {
    endedAt: Date;
    id: string;
}

export interface MatchesRepository {
    page: (userId: string, limit: number, before: MatchCursor | null) => Promise<MatchRow[]>;
    find: (matchId: string, userId: string) => Promise<MatchRow | null>;
    events: (matchId: string, userId: string) => Promise<EventRow[]>;
}

const COIN_TABLE_REASONS = [
    "coinTable.entry",
    "coinTable.win",
    "coinTable.shieldRefund",
    "coinTable.void",
];

const matchColumns = {
    id: matches.id,
    roomCode: matches.roomCode,
    reason: matches.reason,
    settings: matches.settings,
    turns: matches.turns,
    startedAt: matches.startedAt,
    endedAt: matches.endedAt,
};

const playerColumns = {
    matchId: matchPlayers.matchId,
    seat: matchPlayers.seat,
    userId: matchPlayers.userId,
    displayName: matchPlayers.displayName,
    isBot: matchPlayers.isBot,
    won: matchPlayers.won,
    netWorth: matchPlayers.netWorth,
    completeSets: matchPlayers.completeSets,
    bank: matchPlayers.bank,
    steals: matchPlayers.steals,
    vetoes: matchPlayers.vetoes,
    collected: matchPlayers.collected,
};

type MatchBase = Omit<MatchRow, "players" | "coins">;

async function attach(tx: Tx, userId: string, bases: MatchBase[]): Promise<MatchRow[]> {
    if (bases.length === 0) return [];
    const ids = bases.map((m) => m.id);
    const [players, coins] = await Promise.all([
        tx
            .select(playerColumns)
            .from(matchPlayers)
            .where(inArray(matchPlayers.matchId, ids))
            .orderBy(matchPlayers.seat),
        tx
            .select({
                matchId: currencyLedger.referenceId,
                net: sql<number>`coalesce(sum(${currencyLedger.delta}), 0)::int`,
                entry: sql<number>`coalesce(-sum(${currencyLedger.delta}) filter (where ${currencyLedger.reason} = 'coinTable.entry'), 0)::int`,
            })
            .from(currencyLedger)
            .where(
                and(
                    eq(currencyLedger.userId, userId),
                    eq(currencyLedger.currency, "coins"),
                    inArray(currencyLedger.reason, COIN_TABLE_REASONS),
                    inArray(currencyLedger.referenceId, ids)
                )
            )
            .groupBy(currencyLedger.referenceId),
    ]);
    const coinsByMatch = new Map(coins.map(({ matchId, ...rest }) => [matchId, rest]));
    return bases.map((base) => ({
        ...base,
        players: players.flatMap(({ matchId, ...player }) => (matchId === base.id ? [player] : [])),
        coins: coinsByMatch.get(base.id) ?? null,
    }));
}

export function createMatchesRepository(db: Database): MatchesRepository {
    const playedBy = (userId: string) =>
        sql`exists (select 1 from ${matchPlayers} where ${matchPlayers.matchId} = ${matches.id} and ${matchPlayers.userId} = ${userId})`;
    return {
        async page(userId, limit, before) {
            const older = before
                ? sql`(${matchPlayers.endedAt}, ${matchPlayers.matchId}) < (${before.endedAt.toISOString()}::timestamptz, ${before.id}::uuid)`
                : undefined;
            const read = async (tx: Tx) => {
                const bases = await tx
                    .select(matchColumns)
                    .from(matchPlayers)
                    .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
                    .where(and(eq(matchPlayers.userId, userId), older))
                    .orderBy(desc(matchPlayers.endedAt), desc(matchPlayers.matchId))
                    .limit(limit);
                return attach(tx, userId, bases);
            };
            return withTimeout(withUser(db, userId, read), 5000, "Match history page");
        },
        async find(matchId, userId) {
            const read = async (tx: Tx) => {
                const bases = await tx
                    .select(matchColumns)
                    .from(matches)
                    .where(and(eq(matches.id, matchId), playedBy(userId)));
                return (await attach(tx, userId, bases))[0] ?? null;
            };
            return withTimeout(withUser(db, userId, read), 5000, "Match detail");
        },
        events: (matchId, userId) =>
            withTimeout(
                withUser(db, userId, (tx) =>
                    tx
                        .select({
                            seq: matchEvents.seq,
                            type: matchEvents.type,
                            payload: matchEvents.payload,
                            at: matchEvents.at,
                        })
                        .from(matchEvents)
                        .where(eq(matchEvents.matchId, matchId))
                        .orderBy(matchEvents.seq)
                ),
                5000,
                "Match events"
            ),
    };
}
