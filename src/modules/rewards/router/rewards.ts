import { z } from "zod";
import { Router } from "express";
import type { PlayerLookup } from "@/modules/players/player";
import type { RewardsService } from "@/modules/rewards/service/rewards";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";

export interface RewardsHttpDependencies {
    lookupPlayer: PlayerLookup;
    rewards: RewardsService;
}

const claimSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("login") }),
    z.object({ kind: z.literal("matches"), matches: z.number().int().min(1).max(100) }),
]);

export function rewardsRouter(deps: RewardsHttpDependencies): Router {
    const router = Router();
    const auth = requirePlayer(deps.lookupPlayer);
    router.get("/me/daily-rewards", auth, async (_req, res) => {
        res.set("Cache-Control", "no-store").json({
            rewards: await deps.rewards.status(currentPlayer(res).id),
        });
    });
    router.post("/me/daily-rewards/claim", auth, async (req, res) => {
        const request = claimSchema.parse(req.body);
        res.json(await deps.rewards.claim(currentPlayer(res), request));
    });
    return router;
}
