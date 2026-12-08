import { describe, expect, test } from "bun:test";
import { CONFIG_REGISTRY } from "@/modules/config/config.registry";
import {
    slotFor,
    speedFor,
    streakRun,
    solveReward,
    timelineFor,
} from "@/modules/puzzles/puzzles.rewards";

const rules = CONFIG_REGISTRY["daily.rewards"].default;

const timeline = CONFIG_REGISTRY["daily.streak"].default;

describe("Daily Deal rewards", () => {
    test("the speed bonus is full when fast and shrinks evenly to nothing", () => {
        expect(speedFor(rules, 12000)).toBe(1000);
        expect(speedFor(rules, 30000)).toBe(1000);
        expect(speedFor(rules, 165000)).toBe(500);
        expect(speedFor(rules, 60000)).toBe(880);
        expect(speedFor(rules, 300000)).toBe(0);
        expect(speedFor(rules, 900000)).toBe(0);
    });
    test("a solve pays the attempt's base, the speed bonus, and today's streak slot", () => {
        expect(solveReward(rules, timeline, { attempt: 1, ms: 20000, run: 1 })).toEqual({
            base: 3000,
            speed: 1000,
            streak: 250,
            shield: false,
            streakDay: 1,
            coins: 4250,
        });
        expect(solveReward(rules, timeline, { attempt: 3, ms: 400000, run: 7 })).toMatchObject({
            base: 1000,
            speed: 0,
            streak: 5000,
            shield: true,
            coins: 6000,
        });
        expect(solveReward(rules, timeline, { attempt: 9, ms: 0, run: 8 }).streak).toBe(250);
    });
    test("a streak counts back from today, or from yesterday until today is solved", () => {
        expect(streakRun([], "2026-10-23")).toBe(0);
        expect(streakRun(["2026-10-22", "2026-10-21"], "2026-10-23")).toBe(2);
        expect(streakRun(["2026-10-23", "2026-10-22"], "2026-10-23")).toBe(2);
        expect(streakRun(["2026-10-23", "2026-10-21"], "2026-10-23")).toBe(1);
        expect(streakRun(["2026-10-20"], "2026-10-23")).toBe(0);
        expect(slotFor(timeline, 7)).toBe(6);
        expect(slotFor(timeline, 8)).toBe(0);
    });
    test("the timeline marks claimed, earned or up-for-grabs, and upcoming days", () => {
        const statuses = (run: number, solvedToday: boolean) =>
            timelineFor(timeline, run, solvedToday).map((slot): string => slot.status);
        expect(statuses(0, false)).toEqual(["today", ...Array<string>(6).fill("upcoming")]);
        expect(statuses(2, false).slice(0, 4)).toEqual(["claimed", "claimed", "today", "upcoming"]);
        expect(statuses(3, true).slice(0, 4)).toEqual(["claimed", "claimed", "earned", "upcoming"]);
        expect(statuses(7, false)[0]).toBe("today");
    });
});
