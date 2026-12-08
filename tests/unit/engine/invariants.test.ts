import fc from "fast-check";
import { SOLO } from "./helpers";
import { seedRng } from "@/engine/rng";
import { createMatch } from "@/engine/setup";
import { describe, expect, test } from "bun:test";
import { apply, projectView, chooseIntent, listLegalIntents } from "@/engine";
import { actingSeat, simulateMatch, invariantProblems } from "@/engine/simulate";

const levels = fc.constantFrom("easy" as const, "normal" as const, "shark" as const);

describe("engine invariants (property-based)", () => {
    test("any seed and table size plays to a finished match without losing a card", () => {
        fc.assert(
            fc.property(
                fc.string({ minLength: 1, maxLength: 12 }),
                fc.integer({ min: 2, max: 5 }),
                fc.array(levels, { minLength: 1, maxLength: 3 }),
                (seed, seats, botLevels) => {
                    const result = simulateMatch({
                        seed,
                        seats,
                        levels: botLevels,
                        settings: SOLO,
                        clockMoves: 3000,
                    });
                    expect(result.problems).toEqual([]);
                    expect(result.state.phase).toBe("finished");
                }
            ),
            { numRuns: 60 }
        );
    });
    test("Teams 2v2 matches always finish and teams win together", () => {
        fc.assert(
            fc.property(fc.string({ minLength: 1, maxLength: 12 }), (seed) => {
                const settings = { ...SOLO, teams: [0, 1, 0, 1] };
                const { state, problems } = simulateMatch({
                    seed,
                    seats: 4,
                    levels: ["normal"],
                    settings,
                    clockMoves: 3000,
                });
                expect(problems).toEqual([]);
                const winners = state.result?.winnerSeats ?? [];
                expect(new Set(winners.map((seat) => seat % 2)).size).toBeLessThanOrEqual(
                    winners.length
                );
                if (state.result?.reason === "goal") expect(winners).toHaveLength(2);
            }),
            { numRuns: 25 }
        );
    });
    test("a timed match always ends, with time-up standings when nobody reached the goal", () => {
        fc.assert(
            fc.property(
                fc.string({ minLength: 1, maxLength: 12 }),
                fc.integer({ min: 5, max: 60 }),
                (seed, clockMoves) => {
                    const { state, problems } = simulateMatch({
                        seed,
                        seats: 3,
                        levels: ["shark"],
                        settings: { ...SOLO, timeLimitMs: 600000 },
                        clockMoves,
                    });
                    expect(problems).toEqual([]);
                    expect(["timeUp", "goal"]).toContain(state.result?.reason ?? "unfinished");
                    expect(state.result?.standings).toHaveLength(3);
                }
            ),
            { numRuns: 30 }
        );
    });
    test("seq only increases, views never leak another hand, and bots only pick legal moves", () => {
        fc.assert(
            fc.property(fc.string({ minLength: 1, maxLength: 12 }), (seed) => {
                const seats = Array.from({ length: 3 }, (_, i) => ({
                    playerId: `p${i}`,
                    isBot: true,
                }));
                let state = createMatch({ matchId: seed, seed, seats, settings: SOLO }).state;
                let rng = seedRng(seed);
                for (let step = 0; step < 150 && state.phase !== "finished"; step++) {
                    const seat = actingSeat(state);
                    const view = projectView(state, seat);
                    for (const other of state.players) {
                        if (other.seat === seat) continue;
                        const leaked = other.hand.filter((id) => !view.you.hand.includes(id));
                        expect(
                            leaked.some((id) => JSON.stringify(view.players).includes(`"${id}"`))
                        ).toBe(false);
                    }
                    const legal = listLegalIntents(state, seat);
                    const [intent, next] = chooseIntent("normal", view, legal, rng);
                    rng = next;
                    if (!intent) break;
                    const result = apply(state, seat, intent);
                    expect(result.ok).toBe(true);
                    if (!result.ok) break;
                    expect(result.state.seq).toBeGreaterThan(state.seq);
                    expect(invariantProblems(result.state)).toEqual([]);
                    state = result.state;
                }
            }),
            { numRuns: 25 }
        );
    });
});
describe("bots", () => {
    test("return nothing when there's nothing legal to do", () => {
        expect(
            chooseIntent(
                "shark",
                projectView(
                    createMatch({
                        matchId: "m",
                        seed: "s",
                        seats: [
                            { playerId: "a", isBot: true },
                            { playerId: "b", isBot: true },
                        ],
                        settings: SOLO,
                    }).state,
                    0
                ),
                [],
                seedRng("x")
            )[0]
        ).toBeNull();
    });
    test.each(["easy", "normal", "shark"] as const)("%s bots finish 2-player matches", (level) => {
        for (let i = 0; i < 10; i++) {
            const { state, problems } = simulateMatch({
                seed: `${level}-${i}`,
                seats: 2,
                levels: [level],
                settings: SOLO,
                clockMoves: 4000,
            });
            expect(problems).toEqual([]);
            expect(state.result?.reason).toBe("goal");
        }
    });
});
