import { Router } from "express";
import type { PlayerLookup } from "@/modules/players/player";
import type { StatsService } from "@/modules/stats/service/stats";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";

export interface StatsHttpDependencies {
    lookupPlayer: PlayerLookup;
    stats: StatsService;
}

export function statsRouter(deps: StatsHttpDependencies): Router {
    const router = Router();
    router.get("/me/stats", requirePlayer(deps.lookupPlayer), async (_req, res) => {
        const stats = await deps.stats.forPlayer(currentPlayer(res).id);
        res.set("Cache-Control", "no-store").json({ stats });
    });
    return router;
}
