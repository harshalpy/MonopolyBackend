import { SOLO } from "./helpers";
import { createMatch } from "@/engine/setup";
import { describe, expect, test } from "bun:test";
import { seedRng, shuffle, nextFloat } from "@/engine/rng";
import { CARDS, artKeyOf, cardById, DISTRICTS, DISTRICT_IDS } from "@/engine";

describe("catalogue", () => {
    test("has the 106 cards from docs/CARDS.md, each with a unique ID", () => {
        expect(CARDS).toHaveLength(106);
        expect(new Set(CARDS.map((c) => c.id)).size).toBe(106);
        const byType = Object.groupBy(CARDS, (c) => c.type);
        expect(byType.money).toHaveLength(20);
        expect(byType.property).toHaveLength(28);
        expect(byType.wild).toHaveLength(11);
        expect(byType.action).toHaveLength(34);
        expect(byType.rent).toHaveLength(13);
    });
    test("adds up to the card counts and values in docs/CARDS.md", () => {
        const count = (name: string) => CARDS.filter((c) => c.name === name).length;
        expect(count("Windfall")).toBe(10);
        expect(count("Veto")).toBe(3);
        expect(count("Spectrum Wild")).toBe(2);
        expect(count("Citywide Rent")).toBe(3);
        expect(cardById("money-10-a")).toMatchObject({ name: "Mynt vault", value: 10 });
        expect(cardById("prop-midnight-bay-sapphire-point")).toMatchObject({
            value: 4,
            district: "midnight-bay",
        });
        expect(cardById("wild-transit-lines-sky-terrace-a").value).toBe(4);
        expect(CARDS.filter((c) => c.type === "money").reduce((s, c) => s + c.value, 0)).toBe(57);
    });
    test("has 10 districts whose property counts match their set sizes", () => {
        expect(DISTRICT_IDS).toHaveLength(10);
        for (const id of DISTRICT_IDS) {
            expect(DISTRICTS[id].properties).toHaveLength(DISTRICTS[id].rent.length);
        }
        expect(DISTRICTS["transit-lines"].upgradable).toBe(false);
        expect(DISTRICTS["power-water"].upgradable).toBe(false);
    });
    test("every property has its own art; copies of other cards share one face", () => {
        const harbor = cardById("prop-harbor-lane-lantern-pier");
        expect(artKeyOf(harbor)).toBe("prop-harbor-lane-lantern-pier");
        const properties = CARDS.filter((c) => c.type === "property");
        expect(new Set(properties.map(artKeyOf)).size).toBe(28);
        for (const card of properties) expect(artKeyOf(card)).toBe(card.id);
        expect(artKeyOf(cardById("action-veto-a"))).toBe("action-veto");
        expect(artKeyOf(cardById("action-veto-c"))).toBe("action-veto");
        expect(artKeyOf(cardById("money-1-f"))).toBe("money-1");
    });
    test("refuses unknown card IDs", () => {
        expect(() => cardById("money-99-z")).toThrow("Unknown card");
    });
});
describe("seeded RNG", () => {
    test("repeats exactly for the same seed and differs between seeds", () => {
        const [a] = nextFloat(seedRng("one"));
        const [b] = nextFloat(seedRng("one"));
        const [c] = nextFloat(seedRng("two"));
        expect(a).toBe(b);
        expect(a).not.toBe(c);
        expect(a).toBeGreaterThanOrEqual(0);
        expect(a).toBeLessThan(1);
    });
    test("shuffles into a permutation without touching the input", () => {
        const input = [1, 2, 3, 4, 5, 6, 7, 8];
        const [output] = shuffle(input, seedRng("deck"));
        expect([...output].sort()).toEqual(input);
        expect(input).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    });
    test("never ends up with an all-zero state", () => {
        expect(seedRng("").some((word) => word !== 0)).toBe(true);
    });
});
describe("createMatch", () => {
    const seats = (n: number) =>
        Array.from({ length: n }, (_, i) => ({ playerId: `p${i}`, isBot: false }));
    test("deals 5 cards each and the first player draws 2 more", () => {
        const { state, events } = createMatch({
            matchId: "m",
            seed: "s",
            seats: seats(4),
            settings: SOLO,
        });
        const first = state.turn.seat;
        for (const p of state.players) expect(p.hand).toHaveLength(p.seat === first ? 7 : 5);
        expect(state.deck).toHaveLength(106 - 22);
        expect(events.filter((e) => e.type === "turn.started")).toHaveLength(1);
    });
    test("is deterministic for a seed", () => {
        const a = createMatch({
            matchId: "m",
            seed: "same",
            seats: seats(3),
            settings: SOLO,
        }).state;
        const b = createMatch({
            matchId: "m",
            seed: "same",
            seats: seats(3),
            settings: SOLO,
        }).state;
        expect(a).toEqual(b);
    });
    test("needs 2 to 6 seats and a team number for every seat", () => {
        expect(() =>
            createMatch({ matchId: "m", seed: "s", seats: seats(1), settings: SOLO })
        ).toThrow(RangeError);
        expect(() =>
            createMatch({ matchId: "m", seed: "s", seats: seats(7), settings: SOLO })
        ).toThrow(RangeError);
        expect(() =>
            createMatch({
                matchId: "m",
                seed: "s",
                seats: seats(4),
                settings: { ...SOLO, teams: [0, 1] },
            })
        ).toThrow("Teams");
    });
});
