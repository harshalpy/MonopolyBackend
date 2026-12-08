import { z } from "zod";
import { Router } from "express";
import { AppError } from "@/lib/errors";
import { intentSchema } from "@/realtime/protocol";
import type { PlayerLookup } from "@/modules/players/player";
import type { PuzzleService } from "@/modules/puzzles/service/puzzles";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";

export interface PuzzlesHttpDependencies {
    lookupPlayer: PlayerLookup;
    puzzles: PuzzleService;
}

const startSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("tutorial"), lessonId: z.string().trim().min(1).max(40) }),
    z.object({ kind: z.literal("daily") }),
]);

export function puzzlesRouter(deps: PuzzlesHttpDependencies): Router {
    const router = Router();
    const auth = requirePlayer(deps.lookupPlayer);
    router.get("/tutorial", (_req, res) => {
        res.set("Cache-Control", "public, max-age=300").json({ lessons: deps.puzzles.lessons() });
    });
    router.get("/daily", async (req, res) => {
        const player = await deps.lookupPlayer(req.headers);
        res.set("Cache-Control", "no-store").json({
            daily: await deps.puzzles.dailyStatus(player),
        });
    });
    router.get("/daily/hub", async (req, res) => {
        const player = await deps.lookupPlayer(req.headers);
        res.set("Cache-Control", "no-store").json(await deps.puzzles.dailyHub(player));
    });
    router.get("/daily/leaderboard", async (req, res) => {
        const player = await deps.lookupPlayer(req.headers);
        res.set("Cache-Control", "no-store").json(await deps.puzzles.leaderboard(player));
    });
    router.post("/puzzles", auth, async (req, res) => {
        const input = startSchema.parse(req.body);
        res.status(201).json(await deps.puzzles.start(currentPlayer(res), input));
    });
    router.post("/puzzles/:id/intent", auth, async (req, res) => {
        const { id } = z.object({ id: z.uuid() }).parse(req.params);
        const { intent } = z.object({ intent: intentSchema }).parse(req.body);
        const result = await deps.puzzles.move(currentPlayer(res), id, intent);
        if ("error" in result) throw new AppError(422, "ILLEGAL_MOVE", result.error.message);
        res.set("Cache-Control", "no-store").json(result);
    });
    return router;
}
