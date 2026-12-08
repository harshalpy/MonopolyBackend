import { Router } from "express";
import type { PlayerLookup } from "@/modules/players/player";
import type { BootstrapService } from "@/modules/me/service/bootstrap";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";

export interface BootstrapHttpDependencies {
    lookupPlayer: PlayerLookup;
    bootstrap: BootstrapService;
}

export function bootstrapRouter(deps: BootstrapHttpDependencies): Router {
    const router = Router();
    const auth = requirePlayer(deps.lookupPlayer);
    router.get("/me/bootstrap", auth, async (_req, res) => {
        res.set("Cache-Control", "no-store").json(await deps.bootstrap.load(currentPlayer(res).id));
    });
    return router;
}
