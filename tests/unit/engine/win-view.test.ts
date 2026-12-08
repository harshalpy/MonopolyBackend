import { describe, expect, test } from "bun:test";
import { ok, SOLO, rejected, scenario } from "./helpers";
import {
    apply,
    applySystem,
    projectView,
    filterEvents,
    suggestPayment,
    listLegalIntents,
} from "@/engine";

const threeSets = [
    {
        district: "harbor-lane" as const,
        cards: ["prop-harbor-lane-dockside-walk", "prop-harbor-lane-lantern-pier"],
    },
    {
        district: "midnight-bay" as const,
        cards: ["prop-midnight-bay-starlight-quay", "prop-midnight-bay-sapphire-point"],
    },
    {
        district: "power-water" as const,
        cards: ["prop-power-water-solar-works", "prop-power-water-reservoir"],
    },
];

describe("winning", () => {
    test("needs 3 complete sets and 15M in the bank at the same time", () => {
        const almost = scenario([
            { hand: ["money-1-a"], bank: ["money-10-a", "money-3-a"], sets: threeSets },
            {},
        ]);
        const short = ok(apply(almost, 0, { kind: "bank", cardId: "money-1-a" })).state;
        expect(short.phase).toBe("playing");
        const ready = scenario([
            { hand: ["money-2-a"], bank: ["money-10-a", "money-3-a"], sets: threeSets },
            {},
        ]);
        const won = ok(apply(ready, 0, { kind: "bank", cardId: "money-2-a" }));
        expect(won.state.result).toMatchObject({ winnerSeats: [0], reason: "goal" });
        expect(rejected(apply(won.state, 1, { kind: "endTurn" }))).toBe("MATCH_FINISHED");
    });
    test("cash alone doesn't win", () => {
        const rich = scenario([{ hand: ["money-5-a"], bank: ["money-10-a", "money-5-b"] }, {}]);
        expect(ok(apply(rich, 0, { kind: "bank", cardId: "money-5-a" })).state.phase).toBe(
            "playing"
        );
    });
    test("a payment received from another player's move can win the match", () => {
        const state = scenario([
            { hand: ["action-collect-dues-a"], bank: ["money-10-a"], sets: threeSets },
            { bank: ["money-5-a"] },
        ]);
        let next = ok(
            apply(state, 0, { kind: "action", cardId: "action-collect-dues-a", targetSeat: 1 })
        ).state;
        next = ok(apply(next, 1, { kind: "respond", targetSeat: 1 })).state;
        const won = ok(apply(next, 1, { kind: "pay", cardIds: ["money-5-a"] }));
        expect(won.state.result).toMatchObject({ winnerSeats: [0], reason: "goal" });
        expect(won.events.at(-1)?.type).toBe("match.won");
    });
    test("time up goes to the highest net worth; full ties share the win", () => {
        const leader = scenario([{ bank: ["money-5-a"] }, { bank: ["money-3-a"] }]);
        expect(ok(applySystem(leader, { kind: "timeUp" })).state.result).toMatchObject({
            winnerSeats: [0],
            reason: "timeUp",
        });
        const tie = scenario([{ bank: ["money-5-a"] }, { bank: ["money-5-b"] }]);
        expect(ok(applySystem(tie, { kind: "timeUp" })).state.result?.winnerSeats).toEqual([0, 1]);
    });
    test("a winning seat in Teams 2v2 brings its teammate", () => {
        const teams = { ...SOLO, teams: [0, 1, 0, 1] };
        const state = scenario(
            [
                { hand: ["money-2-a"], bank: ["money-10-a", "money-3-a"], sets: threeSets },
                {},
                {},
                {},
            ],
            { settings: teams }
        );
        expect(
            ok(apply(state, 0, { kind: "bank", cardId: "money-2-a" })).state.result?.winnerSeats
        ).toEqual([0, 2]);
    });
    test("teammates can't be targeted and team rent skips them", () => {
        const teams = { ...SOLO, teams: [0, 1, 0, 1] };
        const state = scenario(
            [
                {
                    hand: ["action-collect-dues-a", "rent-harbor-lane-sky-terrace-a"],
                    sets: threeSets.slice(0, 1),
                },
                {},
                {},
                {},
            ],
            { settings: teams }
        );
        expect(
            rejected(
                apply(state, 0, { kind: "action", cardId: "action-collect-dues-a", targetSeat: 2 })
            )
        ).toBe("ILLEGAL_TARGET");
        const rent = ok(
            apply(state, 0, {
                kind: "rent",
                cardId: "rent-harbor-lane-sky-terrace-a",
                district: "harbor-lane",
            })
        );
        expect(rent.state.pending).toBeNull();
        expect(
            rent.events.flatMap((e) => (e.type === "payment.made" ? [e.from] : [])).sort()
        ).toEqual([1, 3]);
    });
});
describe("suggestPayment", () => {
    const owner = (bank: string[], cards: string[] = []) => ({
        seat: 0,
        playerId: "p",
        isBot: false,
        hand: [],
        bank,
        sets: cards.length
            ? [
                  {
                      id: "s",
                      district: "crimson-plaza" as const,
                      cards: cards.map((cardId) => ({
                          cardId,
                          asDistrict: "crimson-plaza" as const,
                      })),
                      storefront: null,
                      skyscraper: null,
                  },
              ]
            : [],
    });
    test("covers the amount with the least overpayment, then fewest cards", () => {
        expect(suggestPayment(owner(["money-1-a", "money-2-a", "money-5-a"]), 2)).toEqual([
            "money-2-a",
        ]);
        expect(suggestPayment(owner(["money-1-a", "money-2-a", "money-5-a"]), 3)).toEqual([
            "money-1-a",
            "money-2-a",
        ]);
        expect(suggestPayment(owner(["money-3-a", "money-4-a", "money-10-a"]), 7)).toEqual([
            "money-3-a",
            "money-4-a",
        ]);
        expect(suggestPayment(owner(["money-1-a", "money-1-b"]), 0)).toEqual([]);
    });
    test("never suggests the same card twice when several bank cards share a value", () => {
        const bank = ["money-2-a", "money-2-b", "money-2-c", "money-2-d", "action-skyscraper-b"];
        const suggested = suggestPayment(owner(bank), 8);
        expect(new Set(suggested).size).toBe(suggested.length);
        expect(suggested).toEqual(["money-2-a", "money-2-b", "action-skyscraper-b"]);
    });
    test("adds properties only when the bank runs short, and hands over everything when it must", () => {
        expect(
            suggestPayment(owner(["money-1-a"], ["prop-crimson-plaza-ruby-boulevard"]), 3)
        ).toEqual(["money-1-a", "prop-crimson-plaza-ruby-boulevard"]);
        expect(
            suggestPayment(
                owner(
                    ["money-5-a"],
                    ["prop-crimson-plaza-ruby-boulevard", "prop-crimson-plaza-cardinal-court"]
                ),
                7
            )
        ).toEqual(["money-5-a", "prop-crimson-plaza-ruby-boulevard"]);
        expect(suggestPayment(owner(["money-1-a"], ["wild-spectrum-a"]), 9)).toEqual(["money-1-a"]);
        expect(
            suggestPayment(owner(["money-5-a"], ["prop-crimson-plaza-ruby-boulevard"]), 3)
        ).toEqual(["money-5-a"]);
    });
});
describe("views", () => {
    test("show your own hand and only the size of everyone else's", () => {
        const state = scenario([{ hand: ["money-1-a"] }, { hand: ["action-veto-a", "money-2-a"] }]);
        const view = projectView(state, 0);
        expect(view.you.hand).toEqual(["money-1-a"]);
        expect(view.players[1]?.handCount).toBe(2);
        expect(JSON.stringify(view)).not.toContain("action-veto-a");
    });
    test("in Teams, show your teammate's hand but never an opponent's", () => {
        const state = scenario(
            [
                { hand: ["money-1-a"] },
                { hand: ["action-veto-a"] },
                { hand: ["money-3-a"] },
                { hand: ["money-5-a"] },
            ],
            { settings: { ...SOLO, teams: [0, 1, 0, 1] } }
        );
        const view = projectView(state, 0);
        expect(view.players[2]?.hand).toEqual(["money-3-a"]);
        expect(view.players[1]?.hand).toBeUndefined();
        expect(view.players[0]?.hand).toBeUndefined();
        expect(JSON.stringify(view)).not.toContain("action-veto-a");
        expect(JSON.stringify(view)).not.toContain("money-5-a");
    });
    test("in Teams, show drawn cards to the drawer's teammate", () => {
        const teams = [0, 1, 0, 1];
        const state = scenario([{}, {}, {}, {}], { settings: { ...SOLO, teams } });
        const { events } = ok(apply(state, 0, { kind: "endTurn" }));
        const drawn = (seat: number) =>
            filterEvents(events, seat, teams).find((e) => e.type === "cards.drawn");
        expect(drawn(3)).toMatchObject({ seat: 1 });
        expect(
            (
                drawn(3) as {
                    cardIds: string[];
                }
            ).cardIds.length
        ).toBeGreaterThan(0);
        expect(drawn(2)).toMatchObject({ cardIds: [] });
    });
    test("quote your rent per district, the way rent cards charge it", () => {
        const state = scenario([
            {
                sets: [
                    {
                        district: "harbor-lane",
                        cards: ["prop-harbor-lane-dockside-walk", "prop-harbor-lane-lantern-pier"],
                        storefront: "action-storefront-a",
                    },
                    { district: "sky-terrace", cards: ["prop-sky-terrace-cloudview-avenue"] },
                ],
            },
            {},
        ]);
        expect(projectView(state, 0).you.rent).toEqual({ "harbor-lane": 6, "sky-terrace": 1 });
        expect(projectView(state, 1).you.rent).toEqual({});
    });
    test("hide drawn cards from other seats", () => {
        const { events } = ok(apply(scenario([{}, {}]), 0, { kind: "endTurn" }));
        const drawn = (seat: number) =>
            filterEvents(events, seat).find((e) => e.type === "cards.drawn");
        expect(drawn(1)).toMatchObject({ cardIds: expect.any(Array) });
        expect(drawn(0)).toMatchObject({ cardIds: [], count: 5 });
    });
    test("prompt the seats that owe a response, a payment, or a discard", () => {
        const state = scenario([
            { hand: ["action-collect-dues-a"] },
            { hand: ["action-veto-a"], bank: ["money-5-a"] },
        ]);
        const pending = ok(
            apply(state, 0, { kind: "action", cardId: "action-collect-dues-a", targetSeat: 1 })
        ).state;
        expect(projectView(pending, 1).prompts).toEqual([
            {
                kind: "respond",
                targetSeat: 1,
                asSource: false,
                vetoCardIds: ["action-veto-a"],
                payment: { amountDue: 5, suggested: ["money-5-a"] },
            },
        ]);
        expect(projectView(pending, 0).prompts).toEqual([]);
        const owing = ok(apply(pending, 1, { kind: "respond", targetSeat: 1 })).state;
        expect(projectView(owing, 1).prompts).toEqual([
            { kind: "pay", amountDue: 5, suggested: ["money-5-a"] },
        ]);
        expect(listLegalIntents(owing, 1)).toEqual([{ kind: "pay", cardIds: ["money-5-a"] }]);
    });
    test("list legal intents only for the seat that can act", () => {
        const state = scenario([{ hand: ["money-1-a", "prop-harbor-lane-dockside-walk"] }, {}]);
        expect(listLegalIntents(state, 1)).toEqual([]);
        expect(listLegalIntents(state, 0)).toEqual(
            expect.arrayContaining([
                { kind: "bank", cardId: "money-1-a" },
                {
                    kind: "lay",
                    cardId: "prop-harbor-lane-dockside-walk",
                    asDistrict: "harbor-lane",
                },
                { kind: "endTurn" },
            ])
        );
        state.phase = "finished";
        expect(listLegalIntents(state, 0)).toEqual([]);
    });
});
