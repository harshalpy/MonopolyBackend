import { withUser } from "@/db/context";
import type { Database } from "@/db/client";
import { withTimeout } from "@/lib/with-timeout";
import { matches, matchPlayers, currencyLedger } from "@/db/schema";
import { and, eq, gte, lt, sql, count, inArray } from "drizzle-orm";

export const LOGIN_REASON = "daily.login";

export const MATCHES_REASON = "daily.matches";

const MIN_HUMAN_SEATS = 2;

export interface RewardsRepository {
    matchesBetween: (userId: string, from: Date, to: Date) => Promise<number>;
    claimed: (userId: string, day: string) => Promise<Set<string>>;
}

export function createRewardsRepository(db: Database): RewardsRepository {
    return {
        async matchesBetween(userId, from, to) {
            const [row] = await withTimeout(
                withUser(db, userId, (tx) =>
                    tx
                        .select({ n: count() })
                        .from(matchPlayers)
                        .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
                        .where(
                            and(
                                eq(matchPlayers.userId, userId),
                                gte(matchPlayers.endedAt, from),
                                lt(matchPlayers.endedAt, to),
                                eq(matchPlayers.away, false),
                                gte(matches.humanSeats, MIN_HUMAN_SEATS)
                            )
                        )
                ),
                5000,
                "Daily matches"
            );
            return row?.n ?? 0;
        },
        async claimed(userId, day) {
            const rows = await withTimeout(
                withUser(db, userId, (tx) =>
                    tx
                        .select({ ref: currencyLedger.referenceId })
                        .from(currencyLedger)
                        .where(
                            and(
                                eq(currencyLedger.userId, userId),
                                eq(currencyLedger.currency, "coins"),
                                inArray(currencyLedger.reason, [LOGIN_REASON, MATCHES_REASON]),
                                sql`${currencyLedger.referenceId} like ${`${day}%`}`
                            )
                        )
                ),
                5000,
                "Daily rewards claimed"
            );
            return new Set(rows.map((r) => r.ref));
        },
    };
}
