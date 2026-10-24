import { z } from "zod";
import { Router } from "express";
import type { PlayerLookup } from "@/modules/players/player";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";
import type { ProgressService } from "@/modules/progress/service/progress";

export interface ProgressHttpDependencies {
    lookupPlayer: PlayerLookup;
    progress: ProgressService;
}

const playerId = z.object({ id: z.uuid() });

export function progressRouter(deps: ProgressHttpDependencies): Router {
    const router = Router();
    const auth = requirePlayer(deps.lookupPlayer);
    const noStore = { "Cache-Control": "no-store" };
    router.get("/me/progress", auth, async (_req, res) => {
        res.set(noStore).json({ progress: await deps.progress.progress(currentPlayer(res)) });
    });
    router.put("/me/pins", auth, async (req, res) => {
        const { pinned } = z
            .object({ pinned: z.array(z.string().max(40)).max(10) })
            .parse(req.body);
        res.json({ pinned: await deps.progress.setPins(currentPlayer(res), pinned) });
    });
    router.get("/me/missions", auth, async (_req, res) => {
        res.set(noStore).json({ missions: await deps.progress.missions(currentPlayer(res)) });
    });
    router.post("/me/missions/claim", auth, async (req, res) => {
        const { period, slot } = z
            .object({ period: z.string().max(10), slot: z.number().int().min(0).max(10) })
            .parse(req.body);
        res.json(await deps.progress.claim(currentPlayer(res), period, slot));
    });
    router.post("/me/missions/reroll", auth, async (req, res) => {
        const { slot } = z.object({ slot: z.number().int().min(0).max(10) }).parse(req.body);
        res.json({ missions: await deps.progress.reroll(currentPlayer(res), slot) });
    });
    router.get("/me/likes", auth, async (_req, res) => {
        res.set(noStore).json({ likes: await deps.progress.likes(currentPlayer(res)) });
    });
    router.get("/players/:id", async (req, res) => {
        const { id } = playerId.parse(req.params);
        res.set(noStore).json({ profile: await deps.progress.profile(id) });
    });
    router.post("/players/:id/like", auth, async (req, res) => {
        const { id } = playerId.parse(req.params);
        res.json({ likes: await deps.progress.like(currentPlayer(res), id) });
    });
    return router;
}
