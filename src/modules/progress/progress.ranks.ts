import { eq } from "drizzle-orm";
import type { Tx } from "@/db/context";
import { grant } from "./progress.apply";
import { playerProgress } from "@/db/schema";
import type { ConfigValue } from "@/modules/config/config.registry";

export type TrophyRules = ConfigValue<"ranks.trophies">;

export type RankTier = ConfigValue<"ranks.tiers">[number];

export function matchTrophies(rules: TrophyRules, won: boolean, coinTable: boolean) {
    if (!won) return rules.finish + rules.loss;
    return rules.finish + (coinTable ? rules.coinTableWin : rules.win);
}

const sorted = (tiers: readonly RankTier[]) => [...tiers].sort((a, b) => a.min - b.min);

export function tierAt(tiers: readonly RankTier[], trophies: number): RankTier {
    const list = sorted(tiers);
    return (
        list.filter((t) => t.min <= trophies).at(-1) ??
        list[0] ?? { id: "bronze", name: "Bronze", min: 0, coins: 0 }
    );
}

export function rankOf(tiers: readonly RankTier[], trophies: number, best: number) {
    const tier = tierAt(tiers, trophies);
    const next = sorted(tiers).find((t) => t.min > trophies) ?? null;
    const view = (t: RankTier) => ({ id: t.id, name: t.name, min: t.min, coins: t.coins });
    return {
        trophies,
        floor: tierAt(tiers, best).min,
        tier: view(tier),
        next: next ? view(next) : null,
    };
}

export async function addTrophies(
    tx: Tx,
    input: {
        userId: string;
        delta: number;
        tiers: readonly RankTier[];
    }
) {
    const [row] = await tx
        .select({ trophies: playerProgress.trophies, best: playerProgress.bestTrophies })
        .from(playerProgress)
        .where(eq(playerProgress.userId, input.userId));
    const before = row ?? { trophies: 0, best: 0 };
    const floor = tierAt(input.tiers, before.best).min;
    const trophies = Math.max(floor, before.trophies + input.delta);
    const best = Math.max(before.best, trophies);
    await tx
        .update(playerProgress)
        .set({ trophies, bestTrophies: best })
        .where(eq(playerProgress.userId, input.userId));
    const promoted = sorted(input.tiers).filter((t) => t.min > before.best && t.min <= best);
    for (const tier of promoted)
        await grant(tx, {
            userId: input.userId,
            coins: tier.coins,
            reason: "rank.tier",
            referenceId: tier.id,
        });
    return { trophies, delta: trophies - before.trophies, promoted: promoted.map((t) => t.id) };
}
