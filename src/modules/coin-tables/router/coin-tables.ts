import { z } from "zod";
import { Router } from "express";
import type { PlayerLookup } from "@/modules/players/player";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";
import type { CoinTableService } from "@/modules/coin-tables/service/coin-tables";

export interface CoinTablesHttpDependencies {
    lookupPlayer: PlayerLookup;
    coinTables: CoinTableService;
}

const queueSchema = z.object({
    tier: z.string().trim().min(1).max(20),
    format: z.string().trim().min(1).max(20),
});

export function coinTablesRouter(deps: CoinTablesHttpDependencies): Router {
    const router = Router();
    const auth = requirePlayer(deps.lookupPlayer);
    router.get("/coin-tables", async (_req, res) => {
        res.set("Cache-Control", "public, max-age=60").json(await deps.coinTables.catalogue());
    });
    router.get("/coin-tables/queue", auth, async (_req, res) => {
        res.set("Cache-Control", "no-store").json({
            queue: await deps.coinTables.status(currentPlayer(res)),
        });
    });
    router.post("/coin-tables/queue", auth, async (req, res) => {
        const input = queueSchema.parse(req.body);
        res.json({ queue: await deps.coinTables.join(currentPlayer(res), input) });
    });
    router.delete("/coin-tables/queue", auth, async (_req, res) => {
        res.json({ queue: await deps.coinTables.leave(currentPlayer(res)) });
    });
    return router;
}
