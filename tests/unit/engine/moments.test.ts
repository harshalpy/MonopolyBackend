import { ok, scenario } from "./helpers";
import { describe, expect, test } from "bun:test";
import { apply, trackMoments, newMomentTracker, type GameState, type Intent } from "@/engine";

function play(start: GameState, steps: [seat: number, intent: Intent][]) {
    let state = start;
    let tracker = newMomentTracker(start);
    const moments = [];
    for (const [seat, intent] of steps) {
        const result = ok(apply(state, seat, intent));
        const tracked = trackMoments(tracker, state, result.events, result.state);
        tracker = tracked.tracker;
        moments.push(...tracked.moments);
        state = result.state;
    }
    return { state, moments, tracker };
}

const midnight = {
    district: "midnight-bay" as const,
    cards: ["prop-midnight-bay-starlight-quay", "prop-midnight-bay-sapphire-point"],
};

describe("moments", () => {
    test("a Hostile Takeover names the stolen district", () => {
        const state = scenario([{ hand: ["action-hostile-takeover-a"] }, { sets: [midnight] }]);
        const setId = state.players[1]?.sets[0]?.id ?? "";
        const { moments } = play(state, [
            [
                0,
                {
                    kind: "action",
                    cardId: "action-hostile-takeover-a",
                    targetSeat: 1,
                    setId,
                },
            ],
            [1, { kind: "respond", targetSeat: 1 }],
        ]);
        expect(moments).toEqual([
            { kind: "takeover", seat: 0, targetSeat: 1, district: "midnight-bay" },
        ]);
    });
    test("laying the last property completes a set", () => {
        const state = scenario([
            {
                hand: ["prop-harbor-lane-lantern-pier"],
                sets: [{ district: "harbor-lane", cards: ["prop-harbor-lane-dockside-walk"] }],
            },
            {},
        ]);
        const setId = state.players[0]?.sets[0]?.id;
        const { moments } = play(state, [
            [
                0,
                {
                    kind: "lay",
                    cardId: "prop-harbor-lane-lantern-pier",
                    asDistrict: "harbor-lane",
                    setId,
                },
            ],
        ]);
        expect(moments).toEqual([{ kind: "setComplete", seat: 0, district: "harbor-lane" }]);
    });
    test("the third Veto in a chain starts a Veto war", () => {
        const state = scenario([
            { hand: ["action-collect-dues-a", "action-veto-a"] },
            { hand: ["action-veto-b", "action-veto-c"], bank: ["money-5-a"] },
        ]);
        const veto = (seat: number, cardId: string): [number, Intent] => [
            seat,
            { kind: "respond", targetSeat: 1, vetoCardId: cardId },
        ];
        const { moments } = play(state, [
            [0, { kind: "action", cardId: "action-collect-dues-a", targetSeat: 1 }],
            veto(1, "action-veto-b"),
            veto(0, "action-veto-a"),
            veto(1, "action-veto-c"),
        ]);
        expect(moments).toEqual([{ kind: "vetoWar", seat: 0, targetSeat: 1, vetoes: 3 }]);
    });
    test("rent worth 10M or more across payers is a big rent", () => {
        const state = scenario([
            { hand: ["rent-evergreen-heights-midnight-bay-a"], sets: [midnight] },
            { bank: ["money-10-a"] },
            { bank: ["money-5-a", "money-4-a"] },
        ]);
        const { moments } = play(state, [
            [
                0,
                {
                    kind: "rent",
                    cardId: "rent-evergreen-heights-midnight-bay-a",
                    district: "midnight-bay",
                },
            ],
        ]);
        expect(moments).toEqual([{ kind: "bigRent", seat: 0, amount: 16, payers: 2 }]);
    });
    test("taking back a card that was just stolen from you is revenge", () => {
        const grab = (seat: number, cardId: string, targetSeat: number): [number, Intent] => [
            seat,
            {
                kind: "action",
                cardId,
                targetSeat,
                targetCardId: "prop-crimson-plaza-ruby-boulevard",
            },
        ];
        const back = scenario([
            {
                hand: ["action-quick-grab-a"],
                sets: [{ district: "crimson-plaza", cards: ["prop-crimson-plaza-ruby-boulevard"] }],
            },
            { hand: ["action-quick-grab-b"] },
        ]);
        const revenge = play(back, [
            [0, { kind: "endTurn" }],
            grab(1, "action-quick-grab-b", 0),
            [0, { kind: "respond", targetSeat: 0 }],
            [1, { kind: "endTurn" }],
            grab(0, "action-quick-grab-a", 1),
            [1, { kind: "respond", targetSeat: 1 }],
        ]);
        expect(revenge.moments).toEqual([{ kind: "revenge", seat: 0, targetSeat: 1 }]);
    });
});
