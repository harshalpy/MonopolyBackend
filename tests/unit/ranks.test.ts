import { describe, expect, test } from "bun:test";
import { CONFIG_REGISTRY } from "@/modules/config/config.registry";
import { rankOf, tierAt, matchTrophies } from "@/modules/progress/progress.ranks";

const tiers = CONFIG_REGISTRY["ranks.tiers"].default;

const rules = CONFIG_REGISTRY["ranks.trophies"].default;

describe("ranks", () => {
    test("a match is worth more for a win, most at a Coin table, and costs a little for a loss", () => {
        expect(matchTrophies(rules, true, false)).toBe(35);
        expect(matchTrophies(rules, true, true)).toBe(45);
        expect(matchTrophies(rules, false, false)).toBe(-10);
    });
    test("tiers go Bronze, Silver, Gold, Diamond, Legend by trophy count", () => {
        expect([0, 399, 400, 1000, 2500, 9999].map((t) => tierAt(tiers, t).name)).toEqual([
            "Bronze",
            "Bronze",
            "Silver",
            "Gold",
            "Diamond",
            "Legend",
        ]);
    });
    test("the rank shows the next tier and the floor from the best ever reached", () => {
        expect(rankOf(tiers, 450, 1100)).toMatchObject({
            trophies: 450,
            floor: 1000,
            tier: { id: "silver" },
            next: { id: "gold", min: 1000 },
        });
        expect(rankOf(tiers, 4000, 4000).next).toBeNull();
    });
});
