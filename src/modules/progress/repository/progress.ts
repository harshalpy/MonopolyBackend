import type { Database } from "@/db/client";
import { withTimeout } from "@/lib/with-timeout";
import { and, eq, sql, count, inArray } from "drizzle-orm";
import { withUser, withReader, withSystem, type Tx } from "@/db/context";
import { addTrophies, type RankTier } from "@/modules/progress/progress.ranks";
import {
    users,
    xpLedger,
    playerLikes,
    currencyLedger,
    playerMissions,
    playerProgress,
    playerAchievements,
} from "@/db/schema";
import {
    pickMissions,
    type Increments,
    type LevelRules,
    type MissionDef,
    type AchievementDef,
} from "@/modules/progress/progress.rules";
import {
    grant,
    addXp,
    countersOf,
    addCounters,
    ensureMissions,
    advanceMissions,
    awardAchievements,
} from "@/modules/progress/progress.apply";

export interface ProgressRules {
    levels: LevelRules;
    achievements: readonly AchievementDef[];
    missions: {
        daily: readonly MissionDef[];
        weekly: readonly MissionDef[];
        dailySlots: number;
        weeklySlots: number;
    };
}

export interface Periods {
    day: string;
    week: string;
}

export interface ApplyInput {
    userId: string;
    reference: string;
    xp: number;
    increments: Increments;
    periods: Periods;
    rules: ProgressRules;
    trophies?: {
        delta: number;
        tiers: readonly RankTier[];
    };
}

export interface ApplyResult {
    applied: boolean;
    xp: number;
    level: number;
    levelUps: number[];
    achievements: {
        id: string;
        tier: number;
    }[];
    missionsDone: string[];
}

const NOTHING: ApplyResult = {
    applied: false,
    xp: 0,
    level: 1,
    levelUps: [],
    achievements: [],
    missionsDone: [],
};

const NO_PROGRESS = { xp: 0, trophies: 0, bestTrophies: 0, pinned: [] as string[] };

async function applyIn(tx: Tx, input: ApplyInput): Promise<ApplyResult> {
    const first = await tx
        .insert(xpLedger)
        .values({
            userId: input.userId,
            delta: input.xp,
            reason: "progress",
            referenceId: input.reference,
        })
        .onConflictDoNothing()
        .returning({ id: xpLedger.id });
    if (first.length === 0) return NOTHING;
    await addCounters(tx, input.userId, input.increments);
    const { xp, level, levelUps } = await addXp(tx, input);
    if (input.trophies) await addTrophies(tx, { userId: input.userId, ...input.trophies });
    const achievements = await awardAchievements(tx, input.userId, input.rules);
    const missionsDone = await advanceMissions(tx, input);
    return { applied: true, xp, level, levelUps, achievements, missionsDone };
}

async function overviewIn(tx: Tx, userId: string) {
    const [progress] = await tx
        .select()
        .from(playerProgress)
        .where(eq(playerProgress.userId, userId));
    const awarded = await tx
        .select({ id: playerAchievements.achievementId, tier: playerAchievements.tier })
        .from(playerAchievements)
        .where(eq(playerAchievements.userId, userId));
    const [likes] = await tx
        .select({ n: count() })
        .from(playerLikes)
        .where(eq(playerLikes.toUserId, userId));
    const [pot] = await tx
        .select({ max: sql<number>`coalesce(max(${currencyLedger.delta}), 0)::int` })
        .from(currencyLedger)
        .where(
            and(
                eq(currencyLedger.userId, userId),
                eq(currencyLedger.currency, "coins"),
                eq(currencyLedger.reason, "coinTable.win")
            )
        );
    const { xp, trophies, bestTrophies, pinned } = progress ?? NO_PROGRESS;
    return {
        xp,
        trophies,
        bestTrophies,
        pinned,
        counters: await countersOf(tx, userId),
        awarded,
        likes: likes?.n ?? 0,
        biggestPot: pot?.max ?? 0,
    };
}

async function claimIn(tx: Tx, userId: string, period: string, slot: number) {
    const claimed = await tx
        .update(playerMissions)
        .set({ claimedAt: new Date() })
        .where(
            and(
                eq(playerMissions.userId, userId),
                eq(playerMissions.period, period),
                eq(playerMissions.slot, slot),
                sql`${playerMissions.completedAt} is not null`,
                sql`${playerMissions.claimedAt} is null`
            )
        )
        .returning({ coins: playerMissions.coins, missionId: playerMissions.missionId });
    const row = claimed[0];
    if (!row) return null;
    await grant(tx, {
        userId,
        coins: row.coins,
        reason: "mission",
        referenceId: `${period}:${slot}:${row.missionId}`,
    });
    return row.coins;
}

interface Reroll {
    userId: string;
    day: string;
    slot: number;
    pool: readonly MissionDef[];
}

async function rerollIn(tx: Tx, { userId, day, slot, pool }: Reroll) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`reroll:${userId}`}))`);
    const mine = and(eq(playerMissions.userId, userId), eq(playerMissions.period, day));
    const rows = await tx.select().from(playerMissions).where(mine);
    const row = rows.find((r) => r.slot === slot);
    if (!row || row.completedAt || rows.some((r) => r.rerolled)) return false;
    const [next] = pickMissions(
        pool,
        1,
        `${userId}:${day}:reroll`,
        rows.map((r) => r.missionId)
    );
    if (!next) return false;
    await tx
        .update(playerMissions)
        .set({
            missionId: next.id,
            target: next.target,
            coins: next.coins,
            progress: 0,
            rerolled: true,
        })
        .where(and(mine, eq(playerMissions.slot, slot)));
    return true;
}

async function likeIn(
    tx: Tx,
    like: {
        from: string;
        to: string;
        day: string;
        perDay: number;
    }
) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${like.from}))`);
    const [given] = await tx
        .select({ n: count() })
        .from(playerLikes)
        .where(and(eq(playerLikes.fromUserId, like.from), eq(playerLikes.day, like.day)));
    if ((given?.n ?? 0) >= like.perDay) return "LIMIT" as const;
    const inserted = await tx.execute(sql`
        insert into player_likes (from_user_id, to_user_id, day)
        values (${like.from}, ${like.to}, ${like.day})
        on conflict do nothing
        returning day
    `);
    return inserted.rows.length > 0 ? ("LIKED" as const) : ("ALREADY" as const);
}

export function createProgressRepository(db: Database) {
    return {
        apply: (input: ApplyInput): Promise<ApplyResult> =>
            withTimeout(
                withSystem(db, "progress.apply", (tx) => applyIn(tx, input)),
                10000,
                "Progress apply"
            ),
        overview: (userId: string, viewerId: string | null) =>
            withReader(db, { viewerId, subjectId: userId, reason: "progress.profile" }, (tx) =>
                overviewIn(tx, userId)
            ),
        async player(userId: string, viewerId: string | null) {
            const reader = { viewerId, subjectId: userId, reason: "progress.player" };
            const [user] = await withReader(db, reader, (tx) =>
                tx
                    .select({ id: users.id, name: users.name, image: users.image })
                    .from(users)
                    .where(eq(users.id, userId))
            );
            return user ?? null;
        },
        async setPins(userId: string, pinned: string[]) {
            await withUser(db, userId, (tx) =>
                tx.execute(sql`
                    insert into player_progress (user_id, pinned)
                    values (${userId}, ${JSON.stringify(pinned)}::jsonb)
                    on conflict (user_id)
                    do update set pinned = excluded.pinned, updated_at = now()
                `)
            );
        },
        missions: (userId: string, periods: Periods, rules: ProgressRules) =>
            withSystem(db, "progress.missions", async (tx) => {
                await ensureMissions(tx, userId, periods, rules);
                return tx
                    .select()
                    .from(playerMissions)
                    .where(
                        and(
                            eq(playerMissions.userId, userId),
                            inArray(playerMissions.period, [periods.day, periods.week])
                        )
                    )
                    .orderBy(playerMissions.period, playerMissions.slot);
            }),
        claim: (userId: string, period: string, slot: number) =>
            withSystem(db, "progress.claim", (tx) => claimIn(tx, userId, period, slot)),
        reroll: (userId: string, day: string, slot: number, pool: readonly MissionDef[]) =>
            withSystem(db, "progress.reroll", (tx) => rerollIn(tx, { userId, day, slot, pool })),
        like: (fromUserId: string, toUserId: string, day: string, perDay: number) =>
            withUser(db, fromUserId, (tx) =>
                likeIn(tx, { from: fromUserId, to: toUserId, day, perDay })
            ),
        async likesGiven(fromUserId: string, day: string) {
            const rows = await withUser(db, fromUserId, (tx) =>
                tx
                    .select({ to: playerLikes.toUserId })
                    .from(playerLikes)
                    .where(and(eq(playerLikes.fromUserId, fromUserId), eq(playerLikes.day, day)))
            );
            return rows.map((r) => r.to);
        },
    };
}

export type ProgressRepository = ReturnType<typeof createProgressRepository>;
