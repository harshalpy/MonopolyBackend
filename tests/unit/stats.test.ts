import request from "supertest";
import { buildTestApp } from "../helpers";
import type { EngineEvent } from "@/engine";
import { describe, expect, test } from "bun:test";
import { seatTotals } from "@/modules/game/game.rules";
import type { Player } from "@/modules/players/player";
import { createStatsService } from "@/modules/stats/service/stats";
import { streaks, type StatsRepository } from "@/modules/stats/repository/stats";

const felix: Player = { id: "u1", name: "Felix", image: null, emailVerified: true };

describe("player stats", () => {
    test("streaks count the current run from the newest match and the longest run", () => {
        expect(streaks([])).toEqual({ currentStreak: 0, bestStreak: 0 });
        expect(streaks([true, true, false, true, true, true])).toEqual({
            currentStreak: 2,
            bestStreak: 3,
        });
        expect(streaks([false, true])).toEqual({ currentStreak: 0, bestStreak: 1 });
    });
    test("seat totals count steals, Vetoes, and Mynt collected", () => {
        const log: {
            event: EngineEvent;
        }[] = [
            { event: { type: "cards.taken", from: 1, to: 0, cardIds: ["a", "b"] } },
            { event: { type: "cards.swapped", seatA: 0, seatB: 1, cardA: "c", cardB: "d" } },
            { event: { type: "veto.played", seat: 0, cardId: "v", targetSeat: 0, sourceSeat: 1 } },
            {
                event: { type: "payment.made", from: 1, to: 0, cardIds: ["m"], amount: 5, due: 5 },
            },
            {
                event: { type: "payment.made", from: 0, to: 1, cardIds: ["n"], amount: 2, due: 2 },
            },
        ];
        expect(seatTotals(log, 0)).toEqual({ steals: 3, vetoes: 1, collected: 5 });
        expect(seatTotals(log, 1)).toEqual({ steals: 0, vetoes: 0, collected: 2 });
    });
    test("GET /me/stats needs a session and returns the player's stats", async () => {
        const asked: string[] = [];
        const stats: StatsRepository = {
            forPlayer: (userId) => {
                asked.push(userId);
                return Promise.resolve({
                    matches: 4,
                    wins: 2,
                    currentStreak: 1,
                    bestStreak: 2,
                    setsCompleted: 9,
                    bestNetWorth: 31,
                    steals: 3,
                    vetoes: 1,
                    collected: 20,
                    recent: [],
                });
            },
        };
        const app = (player: Player | null) =>
            buildTestApp({
                stats: {
                    lookupPlayer: () => Promise.resolve(player),
                    stats: createStatsService({ repository: stats }),
                },
            });
        const denied = await request(app(null)).get("/api/v1/me/stats").expect(401);
        expect(denied.body.error.code).toBe("UNAUTHORIZED");
        const res = await request(app(felix)).get("/api/v1/me/stats").expect(200);
        expect(res.body.stats).toMatchObject({ matches: 4, wins: 2, bestStreak: 2 });
        expect(asked).toEqual(["u1"]);
    });
});
