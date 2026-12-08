import { z } from "zod";
import { Router, raw } from "express";
import { AppError } from "@/lib/errors";
import type { PlayerLookup } from "@/modules/players/player";
import type { PlayerService } from "@/modules/players/service/players";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";
import { AVATAR_MAX_BYTES, parseContentType } from "@/modules/players/avatar-store";

export interface PlayersHttpDependencies {
    lookupPlayer: PlayerLookup;
    players: PlayerService;
}

const beginBodySchema = z.object({
    contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
});

const completeBodySchema = z.object({
    key: z.string().trim().min(8).max(200),
});

const avatarQuerySchema = z.object({ v: z.string().max(32).optional() });

export function playersRouter(deps: PlayersHttpDependencies): Router {
    const router = Router();
    const auth = requirePlayer(deps.lookupPlayer);
    router.post("/me/avatar/upload", auth, async (req, res) => {
        const { contentType } = beginBodySchema.parse(req.body);
        const slot = await deps.players.beginAvatarUpload(currentPlayer(res), contentType);
        res.set("Cache-Control", "no-store").json(slot);
    });
    router.put(
        "/me/avatar/raw",
        auth,
        raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: AVATAR_MAX_BYTES }),
        async (req, res) => {
            if (!deps.players.usesLocalUpload()) {
                throw new AppError(
                    400,
                    "VALIDATION_ERROR",
                    "Use the presigned upload URL from POST /me/avatar/upload."
                );
            }
            const headerType = req.headers["content-type"];
            const headerKey = req.headers["x-upload-key"];
            const contentType = parseContentType(typeof headerType === "string" ? headerType : "");
            const key = typeof headerKey === "string" ? headerKey : "";
            if (!contentType || !key) {
                throw new AppError(
                    400,
                    "VALIDATION_ERROR",
                    "Content-Type and X-Upload-Key are required."
                );
            }
            const body: unknown = req.body;
            const bytes = Buffer.isBuffer(body)
                ? Buffer.from(body)
                : Buffer.from(body instanceof Uint8Array ? body : []);
            await deps.players.putAvatarUpload(currentPlayer(res), key, bytes, contentType);
            res.status(204).end();
        }
    );
    router.post("/me/avatar/complete", auth, async (req, res) => {
        const { key } = completeBodySchema.parse(req.body);
        const image = await deps.players.completeAvatarUpload(currentPlayer(res), key);
        res.set("Cache-Control", "no-store").json({ image });
    });
    router.delete("/me/avatar", auth, async (_req, res) => {
        await deps.players.removeAvatar(currentPlayer(res));
        res.set("Cache-Control", "no-store").json({ image: null });
    });
    router.get("/avatars/:file", async (req, res) => {
        const { file } = z.object({ file: z.string().trim().min(1).max(80) }).parse(req.params);
        const { v } = avatarQuerySchema.parse(req.query);
        const avatar = await deps.players.avatar(file, v);
        if (!avatar) {
            res.status(404).end();
            return;
        }
        res.set({
            "Content-Type": avatar.contentType,
            "Cache-Control": avatar.current ? "public, max-age=31536000, immutable" : "no-cache",
            "Cross-Origin-Resource-Policy": "cross-origin",
        });
        res.send(avatar.bytes);
    });
    return router;
}
