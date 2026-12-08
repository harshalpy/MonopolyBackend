import { apply, applySystem } from "@/engine";
import { describe, expect, test } from "bun:test";
import { ok, rejected, scenario } from "./helpers";

const bank = (
    state: {
        players: {
            bank: string[];
        }[];
    },
    seat: number
) => state.players[seat]?.bank ?? [];

describe("rent", () => {
    const owner = {
        hand: [
            "rent-harbor-lane-sky-terrace-a",
            "action-rent-surge-a",
            "action-rent-surge-b",
            "rent-citywide-a",
        ],
        sets: [
            {
                district: "harbor-lane" as const,
                cards: ["prop-harbor-lane-dockside-walk", "prop-harbor-lane-lantern-pier"],
            },
        ],
    };
    test("Twin Rent charges every other player the set's rent", () => {
        const state = scenario([owner, { bank: ["money-3-a"] }, { bank: ["money-5-a"] }]);
        const charged = ok(
            apply(state, 0, {
                kind: "rent",
                cardId: "rent-harbor-lane-sky-terrace-a",
                district: "harbor-lane",
            })
        );
        expect(charged.events).toContainEqual(
            expect.objectContaining({ type: "rent.charged", amount: 3, targets: [1, 2] })
        );
        let next = ok(apply(charged.state, 1, { kind: "respond", targetSeat: 1 })).state;
        next = ok(apply(next, 2, { kind: "respond", targetSeat: 2 })).state;
        next = ok(apply(next, 1, { kind: "pay", cardIds: ["money-3-a"] })).state;
        next = ok(apply(next, 2, { kind: "pay", cardIds: ["money-5-a"] })).state;
        expect(next.phase).toBe("playing");
        expect(bank(next, 0)).toEqual(["money-3-a", "money-5-a"]);
    });
    test("each Rent Surge doubles the rent and uses a play", () => {
        const state = scenario([owner, { bank: ["money-10-a"] }]);
        const result = ok(
            apply(state, 0, {
                kind: "rent",
                cardId: "rent-harbor-lane-sky-terrace-a",
                district: "harbor-lane",
                surgeCardIds: ["action-rent-surge-a", "action-rent-surge-b"],
            })
        );
        expect(result.state.pending?.targets[0]?.amountDue).toBe(12);
        expect(result.state.turn).toMatchObject({ seat: 0, playsUsed: 3 });
        let next = ok(apply(result.state, 1, { kind: "respond", targetSeat: 1 })).state;
        next = ok(apply(next, 1, { kind: "pay", cardIds: ["money-10-a"] })).state;
        expect(next.turn).toMatchObject({ seat: 1, playsUsed: 0 });
    });
    test("Citywide Rent charges one chosen player for any district you own", () => {
        const state = scenario([owner, { bank: ["money-1-a"] }, {}]);
        expect(
            rejected(
                apply(state, 0, {
                    kind: "rent",
                    cardId: "rent-citywide-a",
                    district: "harbor-lane",
                })
            )
        ).toBe("ILLEGAL_TARGET");
        const result = ok(
            apply(state, 0, {
                kind: "rent",
                cardId: "rent-citywide-a",
                district: "harbor-lane",
                targetSeat: 1,
            })
        );
        expect(result.state.pending?.targets.map((t) => t.seat)).toEqual([1]);
    });
    test("rent needs a matching card, district, and property", () => {
        const state = scenario([owner, {}]);
        expect(
            rejected(
                apply(state, 0, {
                    kind: "rent",
                    cardId: "rent-harbor-lane-sky-terrace-a",
                    district: "midnight-bay",
                })
            )
        ).toBe("ILLEGAL_DISTRICT");
        expect(
            rejected(
                apply(state, 0, {
                    kind: "rent",
                    cardId: "rent-harbor-lane-sky-terrace-a",
                    district: "sky-terrace",
                })
            )
        ).toBe("NO_RENT");
        expect(
            rejected(
                apply(state, 0, {
                    kind: "rent",
                    cardId: "action-rent-surge-a",
                    district: "harbor-lane",
                })
            )
        ).toBe("ILLEGAL_PLAY");
        expect(
            rejected(
                apply(state, 0, {
                    kind: "rent",
                    cardId: "rent-harbor-lane-sky-terrace-a",
                    district: "harbor-lane",
                    surgeCardIds: ["rent-citywide-a"],
                })
            )
        ).toBe("ILLEGAL_PLAY");
    });
    test("a player with nothing on the table pays nothing and owes no debt", () => {
        const state = scenario([owner, {}]);
        const charged = ok(
            apply(state, 0, {
                kind: "rent",
                cardId: "rent-harbor-lane-sky-terrace-a",
                district: "harbor-lane",
            })
        );
        expect(charged.state.phase).toBe("playing");
        expect(charged.state.pending).toBeNull();
        expect(charged.events).toContainEqual({
            type: "payment.made",
            from: 1,
            to: 0,
            cardIds: [],
            amount: 0,
            due: expect.any(Number),
        });
    });
});
describe("paying", () => {
    const setup = () =>
        ok(
            apply(
                scenario([
                    { hand: ["action-collect-dues-a"] },
                    {
                        bank: ["money-1-a", "money-3-a"],
                        sets: [
                            {
                                district: "crimson-plaza",
                                cards: ["prop-crimson-plaza-ruby-boulevard", "wild-spectrum-a"],
                            },
                        ],
                    },
                ]),
                0,
                { kind: "action", cardId: "action-collect-dues-a", targetSeat: 1 }
            )
        ).state;
    test("payments must cover the bill unless they hand over everything", () => {
        const owing = ok(apply(setup(), 1, { kind: "respond", targetSeat: 1 })).state;
        expect(rejected(apply(owing, 1, { kind: "pay", cardIds: ["money-1-a"] }))).toBe(
            "INSUFFICIENT_PAYMENT"
        );
        expect(rejected(apply(owing, 1, { kind: "pay", cardIds: ["wild-spectrum-a"] }))).toBe(
            "CARD_NOT_ON_TABLE"
        );
        expect(
            rejected(apply(owing, 1, { kind: "pay", cardIds: ["money-1-a", "money-1-a"] }))
        ).toBe("CARD_NOT_ON_TABLE");
        expect(
            rejected(
                apply(owing, 1, { kind: "pay", cardIds: ["prop-crimson-plaza-ruby-boulevard"] })
            )
        ).toBe("BANK_FIRST");
        expect(
            rejected(
                apply(owing, 1, {
                    kind: "pay",
                    cardIds: ["money-1-a", "prop-crimson-plaza-ruby-boulevard"],
                })
            )
        ).toBe("BANK_FIRST");
        expect(rejected(apply(owing, 0, { kind: "pay", cardIds: [] }))).toBe("WRONG_PHASE");
        const paid = ok(
            apply(owing, 1, {
                kind: "pay",
                cardIds: ["money-1-a", "money-3-a", "prop-crimson-plaza-ruby-boulevard"],
            })
        ).state;
        expect(paid.players[0]?.sets[0]?.cards[0]?.cardId).toBe(
            "prop-crimson-plaza-ruby-boulevard"
        );
        expect(paid.players[1]?.sets[0]?.cards.map((c) => c.cardId)).toEqual(["wild-spectrum-a"]);
    });
    test("a payment timer pays the suggested cards", () => {
        const owing = ok(apply(setup(), 1, { kind: "respond", targetSeat: 1 })).state;
        const paid = ok(applySystem(owing, { kind: "timeout" })).state;
        // 5M due: bank is only 4M, so both notes go first, then a 3M property.
        expect([...bank(paid, 0)].sort()).toEqual(["money-1-a", "money-3-a"]);
        expect(bank(paid, 1)).toEqual([]);
        expect(paid.players[0]?.sets[0]?.cards[0]?.cardId).toBe(
            "prop-crimson-plaza-ruby-boulevard"
        );
        expect(paid.phase).toBe("playing");
    });
    test("breaking a set moves its upgrades into the owner's bank", () => {
        const state = scenario([
            { hand: ["action-block-party-a"] },
            {
                sets: [
                    {
                        district: "midnight-bay",
                        cards: [
                            "prop-midnight-bay-starlight-quay",
                            "prop-midnight-bay-sapphire-point",
                        ],
                        storefront: "action-storefront-a",
                    },
                ],
            },
        ]);
        let next = ok(apply(state, 0, { kind: "action", cardId: "action-block-party-a" })).state;
        next = ok(apply(next, 1, { kind: "respond", targetSeat: 1 })).state;
        const result = ok(
            apply(next, 1, { kind: "pay", cardIds: ["prop-midnight-bay-starlight-quay"] })
        );
        expect(result.events).toContainEqual(
            expect.objectContaining({ type: "upgrades.returned", seat: 1 })
        );
        expect(bank(result.state, 1)).toEqual(["action-storefront-a"]);
    });
});
describe("Veto chain", () => {
    const start = () =>
        ok(
            apply(
                scenario([
                    { hand: ["action-collect-dues-a", "action-veto-a"] },
                    { hand: ["action-veto-b"], bank: ["money-5-a"] },
                ]),
                0,
                { kind: "action", cardId: "action-collect-dues-a", targetSeat: 1 }
            )
        ).state;
    test("one Veto cancels the action", () => {
        let state = ok(
            apply(start(), 1, { kind: "respond", targetSeat: 1, vetoCardId: "action-veto-b" })
        ).state;
        expect(rejected(apply(state, 1, { kind: "respond", targetSeat: 1 }))).toBe("NOT_YOUR_TURN");
        state = ok(apply(state, 0, { kind: "respond", targetSeat: 1 })).state;
        expect(bank(state, 1)).toEqual(["money-5-a"]);
        expect(state.phase).toBe("playing");
        expect(state.discard).toContain("action-veto-b");
    });
    test("a counter-Veto puts the action back on", () => {
        let state = ok(
            apply(start(), 1, { kind: "respond", targetSeat: 1, vetoCardId: "action-veto-b" })
        ).state;
        state = ok(
            apply(state, 0, { kind: "respond", targetSeat: 1, vetoCardId: "action-veto-a" })
        ).state;
        state = ok(apply(state, 1, { kind: "respond", targetSeat: 1 })).state;
        state = ok(apply(state, 1, { kind: "pay", cardIds: ["money-5-a"] })).state;
        expect(bank(state, 0)).toEqual(["money-5-a"]);
    });
    test("only a Veto from the responder's hand counts", () => {
        const state = start();
        expect(
            rejected(apply(state, 1, { kind: "respond", targetSeat: 1, vetoCardId: "money-5-a" }))
        ).toBe("ILLEGAL_PLAY");
        expect(
            rejected(
                apply(state, 1, { kind: "respond", targetSeat: 1, vetoCardId: "action-veto-a" })
            )
        ).toBe("CARD_NOT_IN_HAND");
        expect(rejected(apply(state, 1, { kind: "respond", targetSeat: 0 }))).toBe(
            "ILLEGAL_TARGET"
        );
        expect(rejected(apply(state, 0, { kind: "bank", cardId: "action-veto-a" }))).toBe(
            "WRONG_PHASE"
        );
    });
    test("a response timer accepts on the target's behalf", () => {
        const state = ok(applySystem(start(), { kind: "timeout" })).state;
        expect(bank(state, 0)).toEqual(["money-5-a"]);
    });
});
describe("action cards", () => {
    test("Windfall draws 2 and goes to the discard pile", () => {
        const state = scenario([{ hand: ["action-windfall-a"] }, {}]);
        const next = ok(apply(state, 0, { kind: "action", cardId: "action-windfall-a" })).state;
        expect(next.players[0]?.hand).toHaveLength(2);
        expect(next.discard).toEqual(["action-windfall-a"]);
    });
    test("Block Party bills every other player 2M", () => {
        const state = scenario([
            { hand: ["action-block-party-a"] },
            { bank: ["money-2-a"] },
            { bank: ["money-2-b"] },
        ]);
        const next = ok(apply(state, 0, { kind: "action", cardId: "action-block-party-a" })).state;
        expect(next.pending?.targets.map((t) => [t.seat, t.amountDue])).toEqual([
            [1, 2],
            [2, 2],
        ]);
    });
    test("Veto and Rent Surge can't be played on their own", () => {
        const state = scenario([
            { hand: ["action-veto-a", "action-rent-surge-a", "money-1-a"] },
            {},
        ]);
        expect(rejected(apply(state, 0, { kind: "action", cardId: "action-veto-a" }))).toBe(
            "ILLEGAL_PLAY"
        );
        expect(rejected(apply(state, 0, { kind: "action", cardId: "action-rent-surge-a" }))).toBe(
            "ILLEGAL_PLAY"
        );
        expect(rejected(apply(state, 0, { kind: "action", cardId: "money-1-a" }))).toBe(
            "ILLEGAL_PLAY"
        );
        expect(rejected(apply(state, 0, { kind: "action", cardId: "action-windfall-a" }))).toBe(
            "CARD_NOT_IN_HAND"
        );
    });
    test("Quick Grab takes one loose property, never one from a complete set", () => {
        const state = scenario([
            { hand: ["action-quick-grab-a"] },
            {
                sets: [
                    {
                        district: "harbor-lane",
                        cards: ["prop-harbor-lane-dockside-walk", "prop-harbor-lane-lantern-pier"],
                    },
                    { district: "midnight-bay", cards: ["prop-midnight-bay-starlight-quay"] },
                ],
            },
        ]);
        expect(
            rejected(
                apply(state, 0, {
                    kind: "action",
                    cardId: "action-quick-grab-a",
                    targetSeat: 1,
                    targetCardId: "prop-harbor-lane-dockside-walk",
                })
            )
        ).toBe("ILLEGAL_TARGET");
        expect(
            rejected(
                apply(state, 0, {
                    kind: "action",
                    cardId: "action-quick-grab-a",
                    targetSeat: 0,
                    targetCardId: "prop-midnight-bay-starlight-quay",
                })
            )
        ).toBe("ILLEGAL_TARGET");
        let next = ok(
            apply(state, 0, {
                kind: "action",
                cardId: "action-quick-grab-a",
                targetSeat: 1,
                targetCardId: "prop-midnight-bay-starlight-quay",
            })
        ).state;
        next = ok(apply(next, 1, { kind: "respond", targetSeat: 1 })).state;
        expect(next.players[0]?.sets[0]?.cards[0]?.cardId).toBe("prop-midnight-bay-starlight-quay");
    });
    test("Swap Meet trades two loose properties", () => {
        const state = scenario([
            {
                hand: ["action-swap-meet-a"],
                sets: [{ district: "sky-terrace", cards: ["prop-sky-terrace-aurora-way"] }],
            },
            { sets: [{ district: "midnight-bay", cards: ["prop-midnight-bay-starlight-quay"] }] },
        ]);
        let next = ok(
            apply(state, 0, {
                kind: "action",
                cardId: "action-swap-meet-a",
                targetSeat: 1,
                targetCardId: "prop-midnight-bay-starlight-quay",
                giveCardId: "prop-sky-terrace-aurora-way",
            })
        ).state;
        next = ok(apply(next, 1, { kind: "respond", targetSeat: 1 })).state;
        expect(next.players[0]?.sets.map((s) => s.district)).toEqual(["midnight-bay"]);
        expect(next.players[1]?.sets.map((s) => s.district)).toEqual(["sky-terrace"]);
    });
    test("Hostile Takeover takes a complete set with its upgrades", () => {
        const set = {
            district: "harbor-lane" as const,
            cards: ["prop-harbor-lane-dockside-walk", "prop-harbor-lane-lantern-pier"],
            storefront: "action-storefront-a",
        };
        const state = scenario([
            { hand: ["action-hostile-takeover-a"] },
            { sets: [set, { district: "sky-terrace", cards: ["prop-sky-terrace-aurora-way"] }] },
        ]);
        expect(
            rejected(
                apply(state, 0, {
                    kind: "action",
                    cardId: "action-hostile-takeover-a",
                    targetSeat: 1,
                    setId: "fixture-set-2",
                })
            )
        ).toBe("SET_NOT_COMPLETE");
        let next = ok(
            apply(state, 0, {
                kind: "action",
                cardId: "action-hostile-takeover-a",
                targetSeat: 1,
                setId: "fixture-set-1",
            })
        ).state;
        next = ok(apply(next, 1, { kind: "respond", targetSeat: 1 })).state;
        expect(next.players[0]?.sets[0]).toMatchObject({
            district: "harbor-lane",
            storefront: "action-storefront-a",
        });
        expect(next.players[1]?.sets).toHaveLength(1);
    });
    test("Storefronts and Skyscrapers go on complete, upgradable sets in order", () => {
        const state = scenario([
            {
                hand: ["action-storefront-a", "action-skyscraper-a", "action-storefront-b"],
                sets: [
                    {
                        district: "harbor-lane",
                        cards: ["prop-harbor-lane-dockside-walk", "prop-harbor-lane-lantern-pier"],
                    },
                    {
                        district: "power-water",
                        cards: ["prop-power-water-solar-works", "prop-power-water-reservoir"],
                    },
                    { district: "sky-terrace", cards: ["prop-sky-terrace-aurora-way"] },
                ],
            },
            {},
        ]);
        const play = (cardId: string, setId: string) =>
            apply(state, 0, { kind: "action", cardId, setId });
        expect(rejected(play("action-skyscraper-a", "fixture-set-1"))).toBe("ILLEGAL_TARGET");
        expect(rejected(play("action-storefront-a", "fixture-set-2"))).toBe("ILLEGAL_TARGET");
        expect(rejected(play("action-storefront-a", "fixture-set-3"))).toBe("SET_NOT_COMPLETE");
        let next = ok(play("action-storefront-a", "fixture-set-1")).state;
        expect(
            rejected(
                apply(next, 0, {
                    kind: "action",
                    cardId: "action-storefront-b",
                    setId: "fixture-set-1",
                })
            )
        ).toBe("ILLEGAL_TARGET");
        next = ok(
            apply(next, 0, {
                kind: "action",
                cardId: "action-skyscraper-a",
                setId: "fixture-set-1",
            })
        ).state;
        expect(next.players[0]?.sets[0]).toMatchObject({
            storefront: "action-storefront-a",
            skyscraper: "action-skyscraper-a",
        });
    });
});
