import fc from "fast-check";
import { configRows } from "./fakes";
import { logger } from "./coin-tables.fakes";
import { describe, expect, test } from "bun:test";
import type { MatchRecord } from "@/modules/game/game.types";
import { createConfigService } from "@/modules/config/service/config";
import {
    ratedSeats,
    nextRatings,
    balanceTeams,
    type RatedSeat,
} from "@/modules/coin-tables/coin-tables.rating";

const seat = (playerId: string, place: number, team: number | null = null): RatedSeat => ({
    playerId,
    place,
    away: false,
    team,
});

const ratings = (entries: Record<string, number>) => new Map(Object.entries(entries));

describe("Coin table Elo", () => {
    test("free-for-all: pairwise against each opponent, scaled so K is the most one match moves", () => {
        const seats = [seat("a", 0), seat("b", 1), seat("c", 2)];
        const next = nextRatings(seats, ratings({ a: 1200, b: 1200, c: 1200 }), 32);
        expect(Object.fromEntries(next)).toEqual({ a: 1216, b: 1200, c: 1184 });
    });
    test("an upset moves ratings more than an expected result", () => {
        const current = ratings({ low: 1000, high: 1400 });
        const upset = nextRatings([seat("low", 0), seat("high", 1)], current, 32);
        const expected = nextRatings([seat("high", 0), seat("low", 1)], current, 32);
        expect((upset.get("low") ?? 0) - 1000).toBe(29);
        expect((expected.get("high") ?? 0) - 1400).toBe(3);
    });
    test("a shared time-up win draws between the winners", () => {
        const next = nextRatings([seat("a", 0), seat("b", 0)], ratings({ a: 1200, b: 1200 }), 32);
        expect(Object.fromEntries(next)).toEqual({ a: 1200, b: 1200 });
    });
    test("Teams: each player moves by their team average against the other team's", () => {
        const seats = [seat("a", 0, 0), seat("b", 2, 1), seat("c", 1, 0), seat("d", 3, 1)];
        const current = ratings({ a: 1100, b: 1200, c: 1300, d: 1200 });
        expect(Object.fromEntries(nextRatings(seats, current, 32))).toEqual({
            a: 1116,
            b: 1184,
            c: 1316,
            d: 1184,
        });
    });
    test("Teams: a player who went Away loses even when their teammate wins", () => {
        const seats = [{ ...seat("a", 9, 0), away: true }, seat("b", 1, 1), seat("c", 0, 0)];
        const next = nextRatings(seats, ratings({ a: 1200, b: 1200, c: 1200 }), 32);
        expect(next.get("a")).toBe(1184);
        expect(next.get("c")).toBe(1216);
    });
    test("free-for-all Elo is zero-sum up to rounding", () => {
        fc.assert(
            fc.property(
                fc.array(
                    fc.record({ rating: fc.integer({ min: 0, max: 3000 }), place: fc.nat(4) }),
                    { minLength: 2, maxLength: 5 }
                ),
                (players) => {
                    const seats = players.map((p, i) => seat(`p${i}`, p.place));
                    const current = new Map(players.map((p, i) => [`p${i}`, p.rating]));
                    const next = nextRatings(seats, current, 32);
                    const moved = seats.reduce(
                        (sum, s) =>
                            sum + (next.get(s.playerId) ?? 0) - (current.get(s.playerId) ?? 0),
                        0
                    );
                    expect(Math.abs(moved)).toBeLessThanOrEqual(players.length / 2);
                }
            )
        );
    });
});

function record(seats: Partial<MatchRecord["seats"][number]>[], winners: number[]) {
    return {
        matchId: "m",
        seats: seats.map((s, seat) => ({ seat, isBot: false, away: false, ...s })),
        state: {
            settings: { teams: null },
            result: {
                reason: "goal",
                winnerSeats: winners,
                standings: [2, 0, 1, 3].map((s) => ({ seat: s })),
            },
        },
    } as unknown as MatchRecord;
}

describe("ratedSeats", () => {
    test("winners first, then standings; Away seats tie for last and bots aren't rated", () => {
        const seats = ratedSeats(
            record(
                [
                    { playerId: "a" },
                    { playerId: "b", away: true },
                    { playerId: "c" },
                    { playerId: null, isBot: true },
                ],
                [1]
            )
        );
        expect(seats.map((s) => [s.playerId, s.place, s.away])).toEqual([
            ["a", 2, false],
            ["b", 5, true],
            ["c", 1, false],
        ]);
    });
});
describe("balanceTeams", () => {
    const split = (
        order: {
            rating: number;
        }[]
    ) => {
        const sum = (idx: number[]) => idx.reduce((s, i) => s + (order[i]?.rating ?? 0), 0);
        return Math.abs(sum([0, 2]) - sum([1, 3]));
    };
    test("keeps join order when every split is equally balanced", () => {
        const players = [1, 2, 3, 4].map((id) => ({ id, rating: 1200 }));
        expect(balanceTeams(players).map((p) => p.id)).toEqual([1, 2, 3, 4]);
    });
    test("always picks the best of the three 2v2 splits", () => {
        fc.assert(
            fc.property(
                fc.array(fc.integer({ min: 0, max: 4000 }), { minLength: 4, maxLength: 4 }),
                (values) => {
                    const players = values.map((rating, id) => ({ id, rating }));
                    const ordered = balanceTeams(players);
                    expect(ordered.map((p) => p.id).sort()).toEqual([0, 1, 2, 3]);
                    const [a, b, c, d] = values as [number, number, number, number];
                    const best = Math.min(
                        Math.abs(a + b - c - d),
                        Math.abs(a + c - b - d),
                        Math.abs(a + d - b - c)
                    );
                    expect(split(ordered)).toBe(best);
                }
            )
        );
    });
});
describe("Coin table rating config", () => {
    const service = (rows: Record<string, unknown>) =>
        createConfigService({ repository: configRows(rows), logger });
    test("defaults, a global override, and an invalid value falling back to the default", async () => {
        const defaults = service({});
        expect(await defaults.get("coinTables.rating")).toEqual({ initial: 1200, kFactor: 32 });
        expect(await defaults.get("coinTables.ratingWindow")).toEqual({
            points: 150,
            growthPerSecond: 5,
        });
        expect(await defaults.get("coinTables.pairCapPerHour")).toBe(3);
        const tuned = service({
            "coinTables.rating": { initial: 1500, kFactor: 24 },
            "coinTables.ratingWindow": { points: 50, growthPerSecond: 2.5 },
            "coinTables.pairCapPerHour": 5,
        });
        expect(await tuned.get("coinTables.rating")).toEqual({ initial: 1500, kFactor: 24 });
        expect(await tuned.get("coinTables.ratingWindow")).toEqual({
            points: 50,
            growthPerSecond: 2.5,
        });
        expect(await tuned.get("coinTables.pairCapPerHour")).toBe(5);
        const broken = service({
            "coinTables.rating": { initial: -1, kFactor: 0 },
            "coinTables.ratingWindow": { points: "wide" },
            "coinTables.pairCapPerHour": 0,
        });
        expect(await broken.get("coinTables.rating")).toEqual({ initial: 1200, kFactor: 32 });
        expect(await broken.get("coinTables.pairCapPerHour")).toBe(3);
        expect((await broken.get("coinTables.ratingWindow")).points).toBe(150);
    });
});
