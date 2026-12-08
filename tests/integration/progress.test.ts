import { eq, and } from "drizzle-orm";
import { loadEnv } from "@/config/env";
import { testDatabases } from "../helpers";
import { users, currencyLedger } from "@/db/schema";
import { afterAll, describe, expect, test } from "bun:test";
import { CONFIG_REGISTRY } from "@/modules/config/config.registry";
import { createProgressRepository } from "@/modules/progress/repository/progress";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const databases = testDatabases(env);

const owner = databases.owner.db;

const [alice, bob] = [crypto.randomUUID(), crypto.randomUUID()];

const periods = { day: "2026-10-21", week: "2026-W43" };

const rules = {
    levels: CONFIG_REGISTRY["progress.levels"].default,
    achievements: CONFIG_REGISTRY["progress.achievements"].default,
    missions: CONFIG_REGISTRY["progress.missions"].default,
};

afterAll(async () => {
    for (const id of [alice, bob]) await owner.delete(users).where(eq(users.id, id));
    await databases.close();
});

const coinsFor = async (userId: string, reason: string) =>
    (
        await owner
            .select({ delta: currencyLedger.delta })
            .from(currencyLedger)
            .where(and(eq(currencyLedger.userId, userId), eq(currencyLedger.reason, reason)))
    ).reduce((sum, r) => sum + r.delta, 0);

describe("progress", () => {
    test("a match applies once: XP, level-up Coins, achievements, and missions", async () => {
        for (const id of [alice, bob])
            await owner.insert(users).values({ id, name: "P", email: `${id}@test.local` });
        const repo = createProgressRepository(databases.app.db);
        const input = {
            userId: alice,
            reference: "match:m1",
            xp: 150,
            increments: {
                "matches": 1,
                "wins": 1,
                "sets": 3,
                "rent": 3,
                "district:harbor-lane": 1,
            },
            periods,
            rules,
        };
        const first = await repo.apply(input);
        expect(first).toMatchObject({ applied: true, xp: 150, level: 2, levelUps: [2] });
        expect(first.achievements).toContainEqual({ id: "tycoon", tier: 1 });
        expect(await repo.apply(input)).toMatchObject({ applied: false });
        expect(await coinsFor(alice, "level.reward")).toBe(100);
        expect(await coinsFor(alice, "achievement")).toBe(300);
        const overview = await repo.overview(alice, alice);
        expect(overview.counters).toMatchObject({
            matches: 1,
            wins: 1,
            sets: 3,
            districts: 1,
            level: 2,
        });
        const missions = await repo.missions(alice, periods, rules);
        expect(missions).toHaveLength(4);
        const done = missions.find((m) => m.completedAt !== null);
        if (done) {
            expect(await repo.claim(alice, done.period, done.slot)).toBe(done.coins);
            expect(await repo.claim(alice, done.period, done.slot)).toBeNull();
        }
        const open = missions.find((m) => m.period === periods.day && m.completedAt === null);
        if (open) {
            expect(await repo.reroll(alice, periods.day, open.slot, rules.missions.daily)).toBe(
                true
            );
            expect(await repo.reroll(alice, periods.day, open.slot, rules.missions.daily)).toBe(
                false
            );
        }
    });
    test("rerolls at the same moment use each day's one reroll once", async () => {
        const repo = createProgressRepository(databases.app.db);
        const days = Array.from(
            { length: 12 },
            (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`
        );
        const race = async (day: string) => {
            const periods = { day, week: "2026-W45" };
            const open = (await repo.missions(bob, periods, rules)).filter(
                (m) => m.period === day && m.completedAt === null
            );
            const outcomes = await Promise.all(
                open.map((m) => repo.reroll(bob, day, m.slot, rules.missions.daily))
            );
            return outcomes.filter(Boolean).length;
        };
        expect(await Promise.all(days.map(race))).toEqual(days.map(() => 1));
    });
    test("likes count once per pair per day, up to the daily limit", async () => {
        const repo = createProgressRepository(databases.app.db);
        expect(await repo.like(bob, alice, periods.day, 1)).toBe("LIKED");
        expect(await repo.like(bob, alice, periods.day, 3)).toBe("ALREADY");
        expect(await repo.like(bob, alice, "2026-10-22", 0)).toBe("LIMIT");
        expect(await repo.likesGiven(bob, periods.day)).toEqual([alice]);
        expect((await repo.overview(alice, alice)).likes).toBe(1);
    });
    test("trophies rise and fall, never below the tier reached, and promotions pay once", async () => {
        const repo = createProgressRepository(databases.app.db);
        const tiers = CONFIG_REGISTRY["ranks.tiers"].default;
        const play = (reference: string, delta: number) =>
            repo.apply({
                userId: bob,
                reference,
                xp: 10,
                increments: { matches: 1 },
                periods,
                rules,
                trophies: { delta, tiers },
            });
        await play("match:t1", 420);
        expect((await repo.overview(bob, bob)).trophies).toBe(420);
        expect(await coinsFor(bob, "rank.tier")).toBe(1000);
        await play("match:t2", -100);
        expect((await repo.overview(bob, bob)).trophies).toBe(400);
        await play("match:t2", -100);
        await play("match:t3", 30);
        expect((await repo.overview(bob, bob)).trophies).toBe(430);
        expect(await coinsFor(bob, "rank.tier")).toBe(1000);
    });
});
