import { z } from "zod";
import { Router } from "express";
import type { PlayerLookup } from "@/modules/players/player";
import type { MatchesService } from "@/modules/matches/service/matches";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";

export interface MatchesHttpDependencies {
    lookupPlayer: PlayerLookup;
    matches: MatchesService;
}

const pageQuery = z.object({
    limit: z.coerce.number().int().min(1).optional(),
    before: z.string().max(64).optional(),
});

const matchParams = z.object({ id: z.string().max(64) });

export function matchesRouter(deps: MatchesHttpDependencies): Router {
    const router = Router();
    const signedIn = requirePlayer(deps.lookupPlayer);
    router.get("/me/matches", signedIn, async (req, res) => {
        const page = await deps.matches.list(currentPlayer(res).id, pageQuery.parse(req.query));
        res.set("Cache-Control", "no-store").json(page);
    });
    router.get("/matches/:id", signedIn, async (req, res) => {
        const { id } = matchParams.parse(req.params);
        const match = await deps.matches.detail(currentPlayer(res).id, id);
        res.set("Cache-Control", "no-store").json({ match });
    });
    router.get("/matches/:id/events", signedIn, async (req, res) => {
        const { id } = matchParams.parse(req.params);
        const events = await deps.matches.events(currentPlayer(res).id, id);
        res.set("Cache-Control", "private, max-age=3600").json({ events });
    });
    return router;
}
