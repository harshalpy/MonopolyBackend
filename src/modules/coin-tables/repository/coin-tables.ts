import type { Database } from "@/db/client";
import { coinTableRatings } from "@/db/schema";
import { withTimeout } from "@/lib/with-timeout";
import { withSystem, type Tx } from "@/db/context";
import { and, eq, sql, desc, inArray } from "drizzle-orm";

interface RateInput {
    matchId: string;
    userIds: string[];
    initial: number;
}

export interface RatingRepository {
    ratings: (userIds: string[], initial: number) => Promise<Map<string, number>>;
    rate: (
        input: RateInput,
        next: (current: Map<string, number>) => Map<string, number>
    ) => Promise<boolean>;
}

async function latest(tx: Tx, userIds: string[], initial: number) {
    const ratings = new Map(userIds.map((id) => [id, initial]));
    if (userIds.length === 0) return ratings;
    const rows = await tx
        .selectDistinctOn([coinTableRatings.userId], {
            userId: coinTableRatings.userId,
            rating: coinTableRatings.rating,
        })
        .from(coinTableRatings)
        .where(inArray(coinTableRatings.userId, userIds))
        .orderBy(coinTableRatings.userId, desc(coinTableRatings.id));
    for (const row of rows) ratings.set(row.userId, row.rating);
    return ratings;
}

const lockSql = (userId: string) =>
    sql`select pg_advisory_xact_lock(hashtext(${`rating:${userId}`}))`;

export function createRatingRepository(db: Database): RatingRepository {
    return {
        ratings: (userIds, initial) =>
            withTimeout(
                withSystem(db, "coinTables.ratings", (tx) => latest(tx, userIds, initial)),
                5000,
                "Coin table ratings"
            ),
        rate({ matchId, userIds, initial }, next) {
            return withTimeout(
                withSystem(db, "coinTables.rate", async (tx) => {
                    const ids = [...new Set(userIds)].sort();
                    for (const id of ids) await tx.execute(lockSql(id));
                    const done = await tx
                        .select({ id: coinTableRatings.id })
                        .from(coinTableRatings)
                        .where(
                            and(
                                inArray(coinTableRatings.userId, ids),
                                eq(coinTableRatings.matchId, matchId)
                            )
                        )
                        .limit(1);
                    if (done.length > 0 || ids.length === 0) return false;
                    const current = await latest(tx, ids, initial);
                    const updated = next(current);
                    await tx
                        .insert(coinTableRatings)
                        .values(
                            ids.map((userId) => ({
                                userId,
                                matchId,
                                rating: updated.get(userId) ?? current.get(userId) ?? initial,
                            }))
                        )
                        .onConflictDoNothing();
                    return true;
                }),
                5000,
                "Coin table rating"
            );
        },
    };
}
