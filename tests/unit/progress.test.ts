import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import type { MatchRecord } from "@/modules/game/game.types";
import { CONFIG_REGISTRY } from "@/modules/config/config.registry";
import { createConfigService } from "@/modules/config/service/config";
import type { StatsRepository } from "@/modules/stats/repository/stats";
import { createProgressService } from "@/modules/progress/service/progress";
import type { ProgressRepository } from "@/modules/progress/repository/progress";
import {
    stepXp,
    matchXp,
    levelFor,
    periodsOf,
    levelCoins,
    pickMissions,
    tiersReached,
} from "@/modules/progress/progress.rules";

const xp = CONFIG_REGISTRY["progress.xp"].default;

const levels = CONFIG_REGISTRY["progress.levels"].default;

const missions = CONFIG_REGISTRY["progress.missions"].default;

const silent = createLogger(loadEnv({ ...baseEnvVars }));

describe("progression rules", () => {
    test("XP adds finishing, winning, sets, steals, and Vetoes, capped per match", () => {
        expect(matchXp(xp, { matches: 1 })).toBe(50);
        expect(matchXp(xp, { matches: 1, wins: 1, sets: 3, steals: 1, vetoes: 1 })).toBe(115);
        expect(matchXp(xp, { matches: 1, wins: 1, sets: 3, steals: 20 })).toBe(150);
    });
    test("each level costs a little more, and the curve stops at the max level", () => {
        expect(stepXp(levels, 1)).toBe(100);
        expect(stepXp(levels, 2)).toBe(120);
        expect(levelFor(levels, 0)).toEqual({ level: 1, xp: 0, floor: 0, next: 100 });
        expect(levelFor(levels, 250)).toEqual({ level: 3, xp: 250, floor: 220, next: 360 });
        expect(levelFor(levels, 10000000).level).toBe(100);
        expect(levelFor(levels, 10000000).next).toBeNull();
    });
    test("levels pay Coins, milestones pay more", () => {
        expect(levelCoins(levels, 2)).toBe(100);
        expect(levelCoins(levels, 10)).toBe(2500);
    });
    test("achievement tiers unlock at each threshold", () => {
        const def = CONFIG_REGISTRY["progress.achievements"].default[0];
        expect(tiersReached(def, 9)).toBe(0);
        expect(tiersReached(def, 25)).toBe(2);
        expect(tiersReached(def, 99)).toBe(3);
    });
    test("missions are a stable, distinct pick per player and period", () => {
        const a = pickMissions(missions.daily, 3, "u1:2026-10-21").map((m) => m.id);
        expect(a).toHaveLength(3);
        expect(new Set(a).size).toBe(3);
        expect(pickMissions(missions.daily, 3, "u1:2026-10-21").map((m) => m.id)).toEqual(a);
        const swap = pickMissions(missions.daily, 1, "u1:2026-10-21:reroll", a);
        expect(a).not.toContain(swap[0]?.id);
    });
    test("periods are the UTC day and ISO week", () => {
        expect(periodsOf(Date.parse("2026-10-21T10:00:00Z"))).toEqual({
            day: "2026-10-21",
            week: "2026-W43",
        });
        expect(periodsOf(Date.parse("2027-01-01T00:00:00Z")).week).toBe("2026-W53");
    });
});
describe("achievement pins", () => {
    const achievements = CONFIG_REGISTRY["progress.achievements"].default;
    const counters = Object.fromEntries(achievements.map((a) => [a.counter, 1000000]));
    const ids = achievements.slice(0, 3).map((a) => a.id);
    const player = { id: "u1", name: "Felix", image: null, emailVerified: true };
    const logger = createLogger(loadEnv({ ...baseEnvVars }));

    function service(rows: Record<string, unknown> = {}) {
        const saved: string[][] = [];
        const repo = {
            overview: () =>
                Promise.resolve({
                    xp: 0,
                    trophies: 0,
                    bestTrophies: 0,
                    pinned: [],
                    counters,
                    awarded: [],
                    likes: 0,
                    biggestPot: 0,
                }),
            setPins: (_id: string, pins: string[]) => Promise.resolve(void saved.push(pins)),
        };
        const progress = createProgressService({
            repo: repo as unknown as ProgressRepository,
            stats: {} as StatsRepository,
            config: createConfigService({ repository: configRows(rows), logger }),
            logger,
        });
        return { progress, saved };
    }

    test("the pin limit comes from progress.maxPins and is returned with progress", async () => {
        const standard = service();
        expect(await standard.progress.setPins(player, ids)).toEqual(ids);
        expect((await standard.progress.progress(player)).maxPins).toBe(3);
        const strict = service({ "progress.maxPins": 1 });
        const error = await strict.progress.setPins(player, ids).catch((e: unknown) => e);
        expect(error).toMatchObject({
            code: "VALIDATION_ERROR",
            message: expect.stringContaining("1"),
        });
        expect(strict.saved).toEqual([]);
        expect((await strict.progress.progress(player)).maxPins).toBe(1);
        const invalid = service({ "progress.maxPins": -1 });
        expect((await invalid.progress.progress(player)).maxPins).toBe(3);
    });
});
describe("recording a finished match", () => {
    test("seats a bot finished (Away or left) earn their player no progress", async () => {
        const applied: string[] = [];
        const repo = {
            apply: (input: { userId: string }) => {
                applied.push(input.userId);
                return Promise.resolve({ applied: true });
            },
        };
        const progress = createProgressService({
            repo: repo as unknown as ProgressRepository,
            stats: {} as StatsRepository,
            config: createConfigService({ repository: configRows(), logger: silent }),
            logger: silent,
        });
        const seat = (n: number, playerId: string | null, extra: object = {}) => ({
            seat: n,
            playerId,
            isBot: playerId === null,
            away: false,
            ...extra,
        });
        const record = {
            matchId: "m1",
            seats: [seat(0, "stayed"), seat(1, "left", { away: true }), seat(2, null)],
            state: { players: [], result: { reason: "goal", winnerSeats: [0], standings: [] } },
        };
        await progress.recordMatch(record as unknown as MatchRecord, [], false);
        expect(applied).toEqual(["stayed"]);
    });
});
