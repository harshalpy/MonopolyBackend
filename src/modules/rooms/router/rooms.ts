import { z } from "zod";
import { Router } from "express";
import type { PlayerLookup } from "@/modules/players/player";
import { roomSettingsInputSchema } from "@/realtime/protocol";
import type { RoomService } from "@/modules/rooms/service/rooms";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";

export interface RoomsHttpDependencies {
    lookupPlayer: PlayerLookup;
    rooms: RoomService;
}

export function roomsRouter(deps: RoomsHttpDependencies): Router {
    const router = Router();
    const auth = requirePlayer(deps.lookupPlayer);
    router.get("/rooms/options", async (_req, res) => {
        res.set("Cache-Control", "public, max-age=60").json(await deps.rooms.options());
    });
    router.get("/rooms/public", async (_req, res) => {
        res.set("Cache-Control", "no-store").json({ rooms: await deps.rooms.listPublic() });
    });
    router.post("/rooms", auth, async (req, res) => {
        const settings = roomSettingsInputSchema.parse(
            (
                req.body as
                    | {
                          settings?: unknown;
                      }
                    | undefined
            )?.settings ?? {}
        );
        const room = await deps.rooms.create(currentPlayer(res), settings);
        res.status(201).json({ room });
    });
    router.get("/rooms/:code", async (req, res) => {
        const { code } = z
            .object({ code: z.string().trim().toUpperCase().length(6) })
            .parse(req.params);
        const viewer = await deps.lookupPlayer(req.headers);
        res.set("Cache-Control", "no-store").json(await deps.rooms.view(code, viewer?.id ?? null));
    });
    return router;
}
