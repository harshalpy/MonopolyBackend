import { DAY_MS, dayOf } from "@/lib/time";
import type { Database } from "@/db/client";
import { withUser, type Tx } from "@/db/context";
import { withTimeout } from "@/lib/with-timeout";
import { matchPlayers, currencyLedger } from "@/db/schema";
import { and, eq, gte, lt, count, inArray } from "drizzle-orm";

export const LOGIN_REASON = "daily.login";

export const MATCHES_REASON = "daily.matches";

interface DaySnapshot {
    matches: number;
    claimed: Set<string>;
}

export interface RewardsRepository {
    matchesBetween: (userId: string, from: Date, to: Date) => Promise<number>;
    claimed: (userId: string, day: string) => Promise<Set<string>>;
    /** Match count + claimed refs in one RLS transaction (daily rewards / bootstrap). */
    daySnapshot: (userId: string, day: string, from: Date, to: Date) => Promise<DaySnapshot>;
}

function nextDayKey(day: string) {
    const start = Date.parse(`${day}T00:00:00.000Z`);
    if (!Number.isFinite(start)) return `${day}\uffff`;
    return dayOf(new Date(start + DAY_MS));
}

async function matchesBetweenOf(tx: Tx, userId: string, from: Date, to: Date) {
    const [row] = await tx
        .select({ n: count() })
        .from(matchPlayers)
        .where(
            and(
                eq(matchPlayers.userId, userId),
                gte(matchPlayers.endedAt, from),
                lt(matchPlayers.endedAt, to),
                eq(matchPlayers.away, false)
            )
        );
    return row?.n ?? 0;
}

async function claimedOf(tx: Tx, userId: string, day: string) {
    const next = nextDayKey(day);
    const rows = await tx
        .select({ ref: currencyLedger.referenceId })
        .from(currencyLedger)
        .where(
            and(
                eq(currencyLedger.userId, userId),
                eq(currencyLedger.currency, "coins"),
                inArray(currencyLedger.reason, [LOGIN_REASON, MATCHES_REASON]),
                gte(currencyLedger.referenceId, day),
                lt(currencyLedger.referenceId, next)
            )
        );
    return new Set(rows.map((r) => r.ref));
}

export function createRewardsRepository(db: Database): RewardsRepository {
    return {
        async matchesBetween(userId, from, to) {
            return withTimeout(
                withUser(db, userId, (tx) => matchesBetweenOf(tx, userId, from, to)),
                5000,
                "Daily matches"
            );
        },
        async claimed(userId, day) {
            return withTimeout(
                withUser(db, userId, (tx) => claimedOf(tx, userId, day)),
                5000,
                "Daily rewards claimed"
            );
        },
        async daySnapshot(userId, day, from, to) {
            return withTimeout(
                withUser(db, userId, async (tx) => {
                    const [matches, claimed] = await Promise.all([
                        matchesBetweenOf(tx, userId, from, to),
                        claimedOf(tx, userId, day),
                    ]);
                    return { matches, claimed };
                }),
                5000,
                "Daily rewards snapshot"
            );
        },
    };
}
