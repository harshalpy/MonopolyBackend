import { DAY_MS, dayOf } from "@/lib/time";
import type { Database } from "@/db/client";
import { withUser, type Tx } from "@/db/context";
import { withTimeout } from "@/lib/with-timeout";
import { matchPlayers, currencyLedger } from "@/db/schema";
import { and, eq, gte, lt, sql, count, inArray } from "drizzle-orm";
import { LOGIN_REASON, MATCHES_REASON } from "@/modules/rewards/repository/rewards";

interface MeBootstrapRow {
    coins: number;
    shields: number;
    comebackClaimed: boolean;
    matches: number;
    claimed: Set<string>;
}

export interface BootstrapRepository {
    load: (userId: string, day: string, from: Date, to: Date) => Promise<MeBootstrapRow>;
}

function nextDayKey(day: string) {
    const start = Date.parse(`${day}T00:00:00.000Z`);
    if (!Number.isFinite(start)) return `${day}\uffff`;
    return dayOf(new Date(start + DAY_MS));
}

interface LoadArgs {
    userId: string;
    day: string;
    from: Date;
    to: Date;
}

async function loadIn(tx: Tx, { userId, day, from, to }: LoadArgs): Promise<MeBootstrapRow> {
    const next = nextDayKey(day);
    const [balanceRows, comebackRows, matchRows, claimedRows] = await Promise.all([
        tx
            .select({
                currency: currencyLedger.currency,
                total: sql<number>`coalesce(sum(${currencyLedger.delta}), 0)::int`,
            })
            .from(currencyLedger)
            .where(eq(currencyLedger.userId, userId))
            .groupBy(currencyLedger.currency),
        tx
            .select({ id: currencyLedger.id })
            .from(currencyLedger)
            .where(
                and(
                    eq(currencyLedger.userId, userId),
                    eq(currencyLedger.currency, "coins"),
                    eq(currencyLedger.reason, "comeback"),
                    eq(currencyLedger.referenceId, day)
                )
            )
            .limit(1),
        tx
            .select({ n: count() })
            .from(matchPlayers)
            .where(
                and(
                    eq(matchPlayers.userId, userId),
                    gte(matchPlayers.endedAt, from),
                    lt(matchPlayers.endedAt, to),
                    eq(matchPlayers.away, false)
                )
            ),
        tx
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
            ),
    ]);
    const total = (currency: string) =>
        balanceRows.find((r) => r.currency === currency)?.total ?? 0;
    return {
        coins: total("coins"),
        shields: total("shield"),
        comebackClaimed: comebackRows.length > 0,
        matches: matchRows[0]?.n ?? 0,
        claimed: new Set(claimedRows.map((r) => r.ref)),
    };
}

export function createBootstrapRepository(db: Database): BootstrapRepository {
    return {
        load: (userId, day, from, to) =>
            withTimeout(
                withUser(db, userId, (tx) => loadIn(tx, { userId, day, from, to })),
                5000,
                "Me bootstrap"
            ),
    };
}
