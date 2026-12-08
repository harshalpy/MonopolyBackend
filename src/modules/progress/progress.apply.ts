import type { Tx } from "@/db/context";
import { and, eq, sql, count, inArray } from "drizzle-orm";
import type { ApplyInput, Periods, ProgressRules } from "@/modules/progress/repository/progress";
import {
    levelFor,
    levelCoins,
    pickMissions,
    tiersReached,
    type Increments,
} from "./progress.rules";
import {
    currencyLedger,
    playerCounters,
    playerMissions,
    playerProgress,
    playerAchievements,
} from "@/db/schema";

interface Grant {
    userId: string;
    coins: number;
    reason: string;
    referenceId: string;
}

export const grant = (tx: Tx, { userId, coins, reason, referenceId }: Grant) =>
    coins > 0
        ? tx
              .insert(currencyLedger)
              .values({ userId, delta: coins, reason, referenceId })
              .onConflictDoNothing()
        : Promise.resolve();

export async function countersOf(tx: Tx, userId: string) {
    const rows = await tx
        .select({ key: playerCounters.key, value: playerCounters.value })
        .from(playerCounters)
        .where(eq(playerCounters.userId, userId));
    return Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, number>;
}

async function setCounter(tx: Tx, userId: string, key: string, value: number) {
    await tx
        .insert(playerCounters)
        .values({ userId, key, value })
        .onConflictDoUpdate({
            target: [playerCounters.userId, playerCounters.key],
            set: { value },
        });
}

export async function addCounters(tx: Tx, userId: string, increments: Increments) {
    for (const [key, inc] of Object.entries(increments)) {
        if (inc <= 0) continue;
        await tx
            .insert(playerCounters)
            .values({ userId, key, value: inc })
            .onConflictDoUpdate({
                target: [playerCounters.userId, playerCounters.key],
                set: { value: sql`${playerCounters.value} + ${inc}` },
            });
    }
    const counters = await countersOf(tx, userId);
    const districts = Object.keys(counters).filter((k) => k.startsWith("district:")).length;
    await setCounter(tx, userId, "districts", districts);
}

export async function addXp(tx: Tx, input: ApplyInput) {
    const [row] = await tx
        .insert(playerProgress)
        .values({ userId: input.userId, xp: input.xp })
        .onConflictDoUpdate({
            target: playerProgress.userId,
            set: { xp: sql`${playerProgress.xp} + ${input.xp}`, updatedAt: new Date() },
        })
        .returning({ xp: playerProgress.xp, level: playerProgress.level });
    const before = row?.level ?? 1;
    const { level } = levelFor(input.rules.levels, row?.xp ?? input.xp);
    const levelUps: number[] = [];
    for (let l = before + 1; l <= level; l++) {
        levelUps.push(l);
        await grant(tx, {
            userId: input.userId,
            coins: levelCoins(input.rules.levels, l),
            reason: "level.reward",
            referenceId: String(l),
        });
    }
    if (level !== before)
        await tx
            .update(playerProgress)
            .set({ level })
            .where(eq(playerProgress.userId, input.userId));
    await setCounter(tx, input.userId, "level", level);
    return { xp: row?.xp ?? input.xp, level, levelUps };
}

export async function awardAchievements(tx: Tx, userId: string, rules: ProgressRules) {
    const counters = await countersOf(tx, userId);
    const owned = await tx
        .select({ id: playerAchievements.achievementId, tier: playerAchievements.tier })
        .from(playerAchievements)
        .where(eq(playerAchievements.userId, userId));
    const has = new Set(owned.map((o) => `${o.id}:${o.tier}`));
    const awarded: {
        id: string;
        tier: number;
    }[] = [];
    for (const def of rules.achievements) {
        const reached = tiersReached(def, counters[def.counter] ?? 0);
        for (let tier = 1; tier <= reached; tier++) {
            if (has.has(`${def.id}:${tier}`)) continue;
            await tx
                .insert(playerAchievements)
                .values({ userId, achievementId: def.id, tier })
                .onConflictDoNothing();
            await grant(tx, {
                userId,
                coins: def.coins[tier - 1] ?? 0,
                reason: "achievement",
                referenceId: `${def.id}:${tier}`,
            });
            awarded.push({ id: def.id, tier });
        }
    }
    return awarded;
}

export async function ensureMissions(
    tx: Tx,
    userId: string,
    periods: Periods,
    rules: ProgressRules
) {
    const plan = [
        { period: periods.day, pool: rules.missions.daily, slots: rules.missions.dailySlots },
        { period: periods.week, pool: rules.missions.weekly, slots: rules.missions.weeklySlots },
    ];
    for (const { period, pool, slots } of plan) {
        if (slots === 0) continue;
        const [existing] = await tx
            .select({ n: count() })
            .from(playerMissions)
            .where(and(eq(playerMissions.userId, userId), eq(playerMissions.period, period)));
        if ((existing?.n ?? 0) > 0) continue;
        const picks = pickMissions(pool, slots, `${userId}:${period}`);
        if (picks.length === 0) continue;
        await tx
            .insert(playerMissions)
            .values(
                picks.map((m, slot) => ({
                    userId,
                    period,
                    slot,
                    missionId: m.id,
                    target: m.target,
                    coins: m.coins,
                }))
            )
            .onConflictDoNothing();
    }
}

export async function advanceMissions(tx: Tx, input: ApplyInput) {
    const { userId, periods, rules, increments } = input;
    await ensureMissions(tx, userId, periods, rules);
    const counterOf = new Map(
        [...rules.missions.daily, ...rules.missions.weekly].map((m) => [m.id, m.counter])
    );
    const rows = await tx
        .select()
        .from(playerMissions)
        .where(
            and(
                eq(playerMissions.userId, userId),
                inArray(playerMissions.period, [periods.day, periods.week])
            )
        );
    const done: string[] = [];
    for (const row of rows) {
        const inc = increments[counterOf.get(row.missionId) ?? ""] ?? 0;
        if (inc <= 0 || row.completedAt) continue;
        const progress = Math.min(row.target, row.progress + inc);
        const completed = progress >= row.target;
        await tx
            .update(playerMissions)
            .set({ progress, completedAt: completed ? new Date() : null })
            .where(
                and(
                    eq(playerMissions.userId, userId),
                    eq(playerMissions.period, row.period),
                    eq(playerMissions.slot, row.slot)
                )
            );
        if (completed) done.push(row.missionId);
    }
    return done;
}
