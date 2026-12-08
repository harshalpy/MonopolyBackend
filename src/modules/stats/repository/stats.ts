import type { Database } from "@/db/client";
import { eq, sql, desc } from "drizzle-orm";
import { withTimeout } from "@/lib/with-timeout";
import { withReader, type Tx } from "@/db/context";
import { matches, matchPlayers } from "@/db/schema";

const STREAK_WINDOW = 200;

const RECENT_MATCHES = 10;

const NO_TOTALS = {
    matches: 0,
    wins: 0,
    setsCompleted: 0,
    bestNetWorth: 0,
    steals: 0,
    vetoes: 0,
    collected: 0,
};

interface PlayerStats {
    matches: number;
    wins: number;
    currentStreak: number;
    bestStreak: number;
    setsCompleted: number;
    bestNetWorth: number;
    steals: number;
    vetoes: number;
    collected: number;
    recent: {
        matchId: string;
        endedAt: string;
        won: boolean;
        netWorth: number;
        completeSets: number;
        players: number;
        reason: string;
    }[];
}

export interface StatsRepository {
    forPlayer: (userId: string, viewerId: string | null) => Promise<PlayerStats>;
}

export function streaks(newestFirst: readonly boolean[]) {
    const current = newestFirst.findIndex((won) => !won);
    let best = 0;
    let run = 0;
    for (const won of newestFirst) {
        run = won ? run + 1 : 0;
        best = Math.max(best, run);
    }
    return { currentStreak: current === -1 ? newestFirst.length : current, bestStreak: best };
}

function statsIn(tx: Tx, userId: string) {
    const mine = eq(matchPlayers.userId, userId);
    const totals = tx
        .select({
            matches: sql<number>`count(*)::int`,
            wins: sql<number>`count(*) filter (where ${matchPlayers.won})::int`,
            setsCompleted: sql<number>`coalesce(sum(${matchPlayers.completeSets}), 0)::int`,
            bestNetWorth: sql<number>`coalesce(max(${matchPlayers.netWorth}), 0)::int`,
            steals: sql<number>`coalesce(sum(${matchPlayers.steals}), 0)::int`,
            vetoes: sql<number>`coalesce(sum(${matchPlayers.vetoes}), 0)::int`,
            collected: sql<number>`coalesce(sum(${matchPlayers.collected}), 0)::int`,
        })
        .from(matchPlayers)
        .where(mine);
    const history = tx
        .select({
            matchId: matchPlayers.matchId,
            endedAt: matchPlayers.endedAt,
            reason: matches.reason,
            won: matchPlayers.won,
            netWorth: matchPlayers.netWorth,
            completeSets: matchPlayers.completeSets,
            players: sql<number>`(select count(*)::int from ${matchPlayers} as mp where mp.match_id = ${matchPlayers.matchId})`,
        })
        .from(matchPlayers)
        .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
        .where(mine)
        .orderBy(desc(matchPlayers.endedAt), desc(matchPlayers.matchId))
        .limit(STREAK_WINDOW);
    return Promise.all([totals, history]);
}

export function createStatsRepository(db: Database): StatsRepository {
    return {
        async forPlayer(userId, viewerId) {
            const reader = { viewerId, subjectId: userId, reason: "stats.profile" };
            const [[sums], rows] = await withTimeout(
                withReader(db, reader, (tx) => statsIn(tx, userId)),
                5000,
                "Player stats"
            );
            return {
                ...(sums ?? NO_TOTALS),
                ...streaks(rows.map((r) => r.won)),
                recent: rows.slice(0, RECENT_MATCHES).map((r) => ({
                    ...r,
                    endedAt: r.endedAt.toISOString(),
                })),
            };
        },
    };
}
