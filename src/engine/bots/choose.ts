import type { Intent } from "../types";
import type { SeatView } from "../view";
import { scoreIntent, type BotStyle } from "./score";
import { nextFloat, pickIndex, type RngState } from "../rng";

export type BotLevel = "easy" | "normal" | "shark";

const STYLES: Record<
    BotLevel,
    BotStyle & {
        noise: number;
    }
> = {
    easy: { aggression: 0.4, savesVeto: false, noise: 60 },
    normal: { aggression: 1, savesVeto: true, noise: 15 },
    shark: { aggression: 1.4, savesVeto: true, noise: 4 },
};

export function chooseIntent(
    level: BotLevel,
    view: SeatView,
    legal: readonly Intent[],
    rng: RngState
): [Intent | null, RngState] {
    if (legal.length === 0) return [null, rng];
    if (level === "easy" && legal.length > 1) {
        const [roll, next] = nextFloat(rng);
        if (roll < 0.25) {
            const [index, after] = pickIndex(legal.length, next);
            return [legal[index] ?? null, after];
        }
    }
    const style = STYLES[level];
    let state = rng;
    let best: Intent | null = null;
    let bestScore = -Infinity;
    for (const intent of legal) {
        const [roll, next] = nextFloat(state);
        state = next;
        const score = scoreIntent(view, intent, style) + roll * style.noise;
        if (score > bestScore) {
            best = intent;
            bestScore = score;
        }
    }
    return [best, state];
}
