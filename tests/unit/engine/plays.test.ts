import { apply, applySystem } from "@/engine";
import { describe, expect, test } from "bun:test";
import { rentFor, isComplete } from "@/engine/sets";
import { ok, setAt, rejected, scenario } from "./helpers";

describe("turns", () => {
    test("bank, lay, and act share 3 plays a turn, and the third play ends the turn", () => {
        let state = scenario([{ hand: ["money-1-a", "money-1-b", "money-1-c", "money-1-d"] }, {}]);
        state = ok(apply(state, 0, { kind: "bank", cardId: "money-1-a" })).state;
        state = ok(apply(state, 0, { kind: "bank", cardId: "money-1-b" })).state;
        expect(state.turn).toMatchObject({ seat: 0, playsUsed: 2 });
        const third = ok(apply(state, 0, { kind: "bank", cardId: "money-1-c" }));
        expect(third.events).toContainEqual({ type: "turn.outOfPlays", seat: 0 });
        expect(third.state.turn).toMatchObject({ seat: 1, playsUsed: 0 });
        expect(third.state.players[0]?.bank).toHaveLength(3);
        expect(rejected(apply(third.state, 0, { kind: "bank", cardId: "money-1-d" }))).toBe(
            "NOT_YOUR_TURN"
        );
    });
    test("running out of plays with more than 7 cards asks for a discard first", () => {
        const hand = [
            ...["money-1-a", "money-1-b", "money-1-c", "money-1-d", "money-1-e", "money-1-f"],
            ...["money-2-a", "money-2-b", "money-2-c", "money-3-a", "money-5-a"],
        ];
        let state = scenario([{ hand }, {}]);
        for (const cardId of ["money-1-a", "money-1-b", "money-1-c"]) {
            state = ok(apply(state, 0, { kind: "bank", cardId })).state;
        }
        expect(state.phase).toBe("discarding");
        expect(state.turn.seat).toBe(0);
    });
    test("only the player whose turn it is can play", () => {
        const state = scenario([{}, { hand: ["money-1-a"] }]);
        expect(rejected(apply(state, 1, { kind: "bank", cardId: "money-1-a" }))).toBe(
            "NOT_YOUR_TURN"
        );
    });
    test("ending a turn passes play on and the next player draws 2", () => {
        const state = scenario([{}, { hand: ["money-2-a"] }]);
        const next = ok(apply(state, 0, { kind: "endTurn" })).state;
        expect(next.turn).toMatchObject({ seat: 1, playsUsed: 0 });
        expect(next.players[1]?.hand).toHaveLength(3);
    });
    test("a player with an empty hand draws 5", () => {
        const next = ok(apply(scenario([{}, {}]), 0, { kind: "endTurn" })).state;
        expect(next.players[1]?.hand).toHaveLength(5);
    });
    test("more than 7 cards means discarding down to 7 before the turn passes", () => {
        const hand = [
            "money-1-a",
            "money-1-b",
            "money-1-c",
            "money-1-d",
            "money-1-e",
            "money-1-f",
            "money-2-a",
            "money-2-b",
            "money-2-c",
        ];
        const state = ok(apply(scenario([{ hand }, {}]), 0, { kind: "endTurn" })).state;
        expect(state.phase).toBe("discarding");
        expect(rejected(apply(state, 0, { kind: "discard", cardIds: ["money-1-a"] }))).toBe(
            "WRONG_DISCARD_COUNT"
        );
        expect(
            rejected(apply(state, 0, { kind: "discard", cardIds: ["money-1-a", "money-5-a"] }))
        ).toBe("CARD_NOT_IN_HAND");
        const done = ok(
            apply(state, 0, { kind: "discard", cardIds: ["money-1-a", "money-1-b"] })
        ).state;
        expect(done.players[0]?.hand).toHaveLength(7);
        expect(done.discard).toEqual(["money-1-a", "money-1-b"]);
        expect(done.turn.seat).toBe(1);
    });
    test("a turn timer ends the turn and discards at random down to 7", () => {
        const hand = [
            "money-1-a",
            "money-1-b",
            "money-1-c",
            "money-1-d",
            "money-1-e",
            "money-1-f",
            "money-2-a",
            "money-2-b",
        ];
        const done = ok(applySystem(scenario([{ hand }, {}]), { kind: "timeout" })).state;
        expect(done.players[0]?.hand).toHaveLength(7);
        expect(done.discard).toHaveLength(1);
        expect(done.turn.seat).toBe(1);
    });
    test("an empty draw pile is rebuilt from the discard pile", () => {
        const state = scenario([{}, {}]);
        state.discard = state.deck.splice(0, state.deck.length);
        const result = ok(apply(state, 0, { kind: "endTurn" }));
        expect(result.events.some((e) => e.type === "deck.reshuffled")).toBe(true);
        expect(result.state.players[1]?.hand).toHaveLength(5);
    });
    test("drawing stops when both piles are empty", () => {
        const state = scenario([{}, {}]);
        state.players[0]?.bank.push(...state.deck.splice(0));
        const next = ok(apply(state, 0, { kind: "endTurn" })).state;
        expect(next.players[1]?.hand).toHaveLength(0);
    });
});
describe("banking and laying", () => {
    test("properties can never be banked", () => {
        const state = scenario([
            { hand: ["prop-harbor-lane-dockside-walk", "wild-spectrum-a"] },
            {},
        ]);
        expect(
            rejected(apply(state, 0, { kind: "bank", cardId: "prop-harbor-lane-dockside-walk" }))
        ).toBe("CANNOT_BANK_PROPERTY");
        expect(rejected(apply(state, 0, { kind: "bank", cardId: "wild-spectrum-a" }))).toBe(
            "CANNOT_BANK_PROPERTY"
        );
    });
    test("cards must be in your hand", () => {
        expect(rejected(apply(scenario([{}, {}]), 0, { kind: "bank", cardId: "money-1-a" }))).toBe(
            "CARD_NOT_IN_HAND"
        );
    });
    test("laying fills a set, and an extra property starts a new one", () => {
        const hand = [
            "prop-harbor-lane-dockside-walk",
            "prop-harbor-lane-lantern-pier",
            "wild-sky-terrace-harbor-lane-a",
        ];
        let state = scenario([{ hand }, {}]);
        for (const cardId of hand)
            state = ok(apply(state, 0, { kind: "lay", cardId, asDistrict: "harbor-lane" })).state;
        const sets = state.players[0]?.sets ?? [];
        expect(sets).toHaveLength(2);
        expect(sets.map((s) => s.cards.length)).toEqual([2, 1]);
        expect(isComplete(setAt(state, 0, 0))).toBe(true);
        expect(rentFor(setAt(state, 0, 0))).toBe(3);
    });
    test("a card can only join a district it belongs to", () => {
        const state = scenario([{ hand: ["prop-harbor-lane-dockside-walk", "money-1-a"] }, {}]);
        expect(
            rejected(
                apply(state, 0, {
                    kind: "lay",
                    cardId: "prop-harbor-lane-dockside-walk",
                    asDistrict: "sky-terrace",
                })
            )
        ).toBe("ILLEGAL_DISTRICT");
        expect(
            rejected(
                apply(state, 0, { kind: "lay", cardId: "money-1-a", asDistrict: "sky-terrace" })
            )
        ).toBe("ILLEGAL_DISTRICT");
    });
    test("a chosen set is used when it fits", () => {
        const state = scenario([
            {
                hand: ["wild-spectrum-a"],
                sets: [
                    { district: "crimson-plaza", cards: ["prop-crimson-plaza-ruby-boulevard"] },
                    { district: "crimson-plaza", cards: ["prop-crimson-plaza-cardinal-court"] },
                ],
            },
            {},
        ]);
        const intent = {
            kind: "lay",
            cardId: "wild-spectrum-a",
            asDistrict: "crimson-plaza",
            setId: "fixture-set-2",
        } as const;
        const next = ok(apply(state, 0, intent)).state;
        expect(next.players[0]?.sets.find((s) => s.id === "fixture-set-2")?.cards).toHaveLength(2);
    });
    test("a set of only Spectrum Wilds charges nothing and is never complete", () => {
        const state = scenario([
            { sets: [{ district: "harbor-lane", cards: ["wild-spectrum-a", "wild-spectrum-b"] }] },
            {},
        ]);
        const set = setAt(state, 0, 0);
        expect(isComplete(set)).toBe(false);
        expect(rentFor(set)).toBe(0);
    });
    test("moving a wild between sets uses one play", () => {
        const state = scenario([
            {
                sets: [
                    { district: "sky-terrace", cards: ["wild-sky-terrace-harbor-lane-a"] },
                    { district: "harbor-lane", cards: ["prop-harbor-lane-dockside-walk"] },
                ],
            },
            {},
        ]);
        const moved = ok(
            apply(state, 0, {
                kind: "moveWild",
                cardId: "wild-sky-terrace-harbor-lane-a",
                asDistrict: "harbor-lane",
            })
        ).state;
        expect(moved.players[0]?.sets).toHaveLength(1);
        expect(moved.turn.playsUsed).toBe(1);
        expect(
            rejected(
                apply(state, 0, {
                    kind: "moveWild",
                    cardId: "prop-harbor-lane-dockside-walk",
                    asDistrict: "harbor-lane",
                })
            )
        ).toBe("CARD_NOT_ON_TABLE");
        expect(
            rejected(
                apply(state, 0, {
                    kind: "moveWild",
                    cardId: "wild-sky-terrace-harbor-lane-a",
                    asDistrict: "midnight-bay",
                })
            )
        ).toBe("ILLEGAL_DISTRICT");
        state.turn.playsUsed = 3;
        expect(
            rejected(
                apply(state, 0, {
                    kind: "moveWild",
                    cardId: "wild-sky-terrace-harbor-lane-a",
                    asDistrict: "harbor-lane",
                })
            )
        ).toBe("NO_PLAYS_LEFT");
    });
    test("finished matches refuse every intent", () => {
        const state = scenario([{ hand: ["money-1-a"] }, {}]);
        state.phase = "finished";
        expect(rejected(apply(state, 0, { kind: "bank", cardId: "money-1-a" }))).toBe(
            "MATCH_FINISHED"
        );
        expect(rejected(applySystem(state, { kind: "timeout" }))).toBe("MATCH_FINISHED");
    });
    test("prompts can only be answered while something is pending", () => {
        const state = scenario([{}, {}]);
        expect(rejected(apply(state, 0, { kind: "pay", cardIds: [] }))).toBe("WRONG_PHASE");
        expect(rejected(apply(state, 0, { kind: "discard", cardIds: [] }))).toBe("WRONG_PHASE");
        expect(rejected(apply(state, 1, { kind: "respond", targetSeat: 1 }))).toBe("WRONG_PHASE");
    });
});
