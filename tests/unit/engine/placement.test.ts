import { describe, expect, test } from "bun:test";
import { rentFor, bankTotal } from "@/engine/sets";
import { ok, setAt, rejected, scenario } from "./helpers";
import { apply, listLegalIntents, listPlayerIntents } from "@/engine";

const HARBOR = ["prop-harbor-lane-dockside-walk", "prop-harbor-lane-lantern-pier"];

const MIDNIGHT = ["prop-midnight-bay-starlight-quay", "prop-midnight-bay-sapphire-point"];

describe("banking Twin Wilds", () => {
    test("a Twin Wild can be banked as cash, but a Spectrum Wild can't", () => {
        const state = scenario([
            { hand: ["wild-sky-terrace-harbor-lane-a", "wild-spectrum-a"] },
            {},
        ]);
        const banked = ok(
            apply(state, 0, { kind: "bank", cardId: "wild-sky-terrace-harbor-lane-a" })
        );
        expect(banked.state.players[0]?.bank).toEqual(["wild-sky-terrace-harbor-lane-a"]);
        expect(bankTotal(banked.state.players[0] ?? { bank: [] })).toBe(1);
        expect(rejected(apply(state, 0, { kind: "bank", cardId: "wild-spectrum-a" }))).toBe(
            "CANNOT_BANK_PROPERTY"
        );
    });
});
describe("placing cards from the bank", () => {
    test("a banked Storefront goes onto a complete set for one play", () => {
        const state = scenario([
            { bank: ["action-storefront-a"], sets: [{ district: "harbor-lane", cards: HARBOR }] },
            {},
        ]);
        const setId = setAt(state, 0, 0).id;
        const placed = ok(apply(state, 0, { kind: "place", cardId: "action-storefront-a", setId }));
        expect(placed.state.players[0]?.bank).toEqual([]);
        expect(setAt(placed.state, 0, 0).storefront).toBe("action-storefront-a");
        expect(rentFor(setAt(placed.state, 0, 0))).toBe(6);
        expect(placed.state.turn.playsUsed).toBe(1);
        expect(placed.events).toContainEqual({
            type: "bank.placed",
            seat: 0,
            cardId: "action-storefront-a",
            setId,
            asDistrict: null,
        });
    });
    test("upgrades from the bank follow the same rules as from the hand", () => {
        const state = scenario([
            {
                bank: ["action-skyscraper-a", "action-storefront-a"],
                sets: [
                    { district: "harbor-lane", cards: [HARBOR[0] ?? ""] },
                    { district: "midnight-bay", cards: MIDNIGHT },
                ],
            },
            {},
        ]);
        const [loose, full] = [setAt(state, 0, 0).id, setAt(state, 0, 1).id];
        expect(
            rejected(
                apply(state, 0, { kind: "place", cardId: "action-storefront-a", setId: loose })
            )
        ).toBe("SET_NOT_COMPLETE");
        expect(
            rejected(apply(state, 0, { kind: "place", cardId: "action-skyscraper-a", setId: full }))
        ).toBe("ILLEGAL_TARGET");
        expect(
            rejected(apply(state, 0, { kind: "place", cardId: "action-storefront-b", setId: full }))
        ).toBe("CARD_NOT_IN_BANK");
    });
    test("a banked Twin Wild can be laid into a set later", () => {
        const state = scenario([
            {
                bank: ["wild-sky-terrace-harbor-lane-a", "money-1-a"],
                sets: [{ district: "harbor-lane", cards: [HARBOR[0] ?? ""] }],
            },
            {},
        ]);
        const placed = ok(
            apply(state, 0, {
                kind: "place",
                cardId: "wild-sky-terrace-harbor-lane-a",
                asDistrict: "harbor-lane",
            })
        ).state;
        expect(placed.players[0]?.bank).toEqual(["money-1-a"]);
        expect(setAt(placed, 0, 0).cards).toHaveLength(2);
        expect(
            rejected(
                apply(state, 0, {
                    kind: "place",
                    cardId: "wild-sky-terrace-harbor-lane-a",
                    asDistrict: "midnight-bay",
                })
            )
        ).toBe("ILLEGAL_DISTRICT");
        expect(rejected(apply(state, 0, { kind: "place", cardId: "money-1-a" }))).toBe(
            "ILLEGAL_PLAY"
        );
    });
    test("upgrades that fell into the bank from a broken set can go back on the table", () => {
        const state = scenario([
            {
                hand: ["prop-harbor-lane-lantern-pier"],
                bank: ["action-storefront-a"],
                sets: [{ district: "harbor-lane", cards: [HARBOR[0] ?? ""] }],
            },
            {},
        ]);
        const laid = ok(
            apply(state, 0, {
                kind: "lay",
                cardId: "prop-harbor-lane-lantern-pier",
                asDistrict: "harbor-lane",
            })
        ).state;
        const legal = listLegalIntents(laid, 0);
        expect(legal).toContainEqual({
            kind: "place",
            cardId: "action-storefront-a",
            setId: setAt(laid, 0, 0).id,
        });
    });
});
describe("moving upgrades", () => {
    const twoFullSets = () =>
        scenario([
            {
                sets: [
                    { district: "harbor-lane", cards: HARBOR, storefront: "action-storefront-a" },
                    { district: "midnight-bay", cards: MIDNIGHT },
                ],
            },
            {},
        ]);
    test("moving an upgrade to another complete set uses one play", () => {
        const state = twoFullSets();
        const [from, to] = [setAt(state, 0, 0).id, setAt(state, 0, 1).id];
        const moved = ok(
            apply(state, 0, { kind: "moveUpgrade", cardId: "action-storefront-a", setId: to })
        );
        expect(setAt(moved.state, 0, 0).storefront).toBeNull();
        expect(setAt(moved.state, 0, 1).storefront).toBe("action-storefront-a");
        expect(moved.state.turn.playsUsed).toBe(1);
        expect(moved.events).toContainEqual({
            type: "upgrade.moved",
            seat: 0,
            cardId: "action-storefront-a",
            fromSetId: from,
            setId: to,
        });
        state.turn.playsUsed = 3;
        expect(
            rejected(
                apply(state, 0, { kind: "moveUpgrade", cardId: "action-storefront-a", setId: to })
            )
        ).toBe("NO_PLAYS_LEFT");
    });
    test("a Storefront under a Skyscraper stays put, and upgrades only move to valid sets", () => {
        const state = scenario([
            {
                sets: [
                    {
                        district: "harbor-lane",
                        cards: HARBOR,
                        storefront: "action-storefront-a",
                        skyscraper: "action-skyscraper-a",
                    },
                    { district: "midnight-bay", cards: MIDNIGHT },
                ],
            },
            {},
        ]);
        const to = setAt(state, 0, 1).id;
        expect(
            rejected(
                apply(state, 0, { kind: "moveUpgrade", cardId: "action-storefront-a", setId: to })
            )
        ).toBe("ILLEGAL_PLAY");
        expect(
            rejected(
                apply(state, 0, { kind: "moveUpgrade", cardId: "action-skyscraper-a", setId: to })
            )
        ).toBe("ILLEGAL_TARGET");
        expect(
            rejected(
                apply(state, 0, { kind: "moveUpgrade", cardId: "action-storefront-b", setId: to })
            )
        ).toBe("CARD_NOT_ON_TABLE");
    });
    test("rearranges are legal only while plays remain, for people and bots alike", () => {
        const state = twoFullSets();
        const move = {
            kind: "moveUpgrade" as const,
            cardId: "action-storefront-a",
            setId: setAt(state, 0, 1).id,
        };
        expect(listPlayerIntents(state, 0)).toContainEqual(move);
        expect(listLegalIntents(state, 0)).toContainEqual(move);
        expect(listPlayerIntents(state, 1)).not.toContainEqual(move);
        state.turn.playsUsed = 3;
        expect(listLegalIntents(state, 0)).not.toContainEqual(move);
    });
    test("an upgrade can move back into the bank for one play", () => {
        const state = twoFullSets();
        const from = setAt(state, 0, 0).id;
        const banked = ok(apply(state, 0, { kind: "bankUpgrade", cardId: "action-storefront-a" }));
        expect(setAt(banked.state, 0, 0).storefront).toBeNull();
        expect(banked.state.players[0]?.bank).toEqual(["action-storefront-a"]);
        expect(bankTotal(banked.state.players[0] ?? { bank: [] })).toBe(3);
        expect(banked.state.turn.playsUsed).toBe(1);
        expect(banked.events).toContainEqual({
            type: "upgrade.banked",
            seat: 0,
            cardId: "action-storefront-a",
            fromSetId: from,
        });
        expect(listLegalIntents(state, 0)).toContainEqual({
            kind: "bankUpgrade",
            cardId: "action-storefront-a",
        });
        expect(
            rejected(apply(state, 0, { kind: "bankUpgrade", cardId: "action-storefront-b" }))
        ).toBe("CARD_NOT_ON_TABLE");
    });
});
