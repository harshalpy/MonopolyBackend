import { Router } from "express";
import { createHash } from "node:crypto";
import { CARDS, DISTRICTS, artKeyOf } from "@/engine";
import type { PlayerLookup } from "@/modules/players/player";
import type { TicketService } from "@/realtime/service/tickets";
import type { ConfigService } from "@/modules/config/service/config";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";

export interface GameHttpDependencies {
    lookupPlayer: PlayerLookup;
    config: ConfigService;
    tickets: TicketService;
}

const CATALOGUE = {
    districts: Object.values(DISTRICTS),
    cards: CARDS.map((card) => ({ ...card, art: artKeyOf(card) })),
};

const CATALOGUE_BODY = JSON.stringify(CATALOGUE);

const CATALOGUE_ETAG = `"${createHash("sha256").update(CATALOGUE_BODY).digest("hex").slice(0, 16)}"`;

export function gameRouter(deps: GameHttpDependencies): Router {
    const router = Router();
    const auth = requirePlayer(deps.lookupPlayer);
    router.get("/catalogue", (req, res) => {
        res.set({ "ETag": CATALOGUE_ETAG, "Cache-Control": "public, max-age=300" });
        if (req.headers["if-none-match"] === CATALOGUE_ETAG) {
            res.status(304).end();
            return;
        }
        res.type("json").send(CATALOGUE_BODY);
    });
    router.get("/app/status", async (_req, res) => {
        const [minClientVersion, featureFlags] = await Promise.all([
            deps.config.get("app.minClientVersion"),
            deps.config.get("app.featureFlags"),
        ]);
        res.set("Cache-Control", "no-store").json({ minClientVersion, featureFlags });
    });
    router.get("/me", auth, (_req, res) => {
        res.set("Cache-Control", "no-store").json({ player: currentPlayer(res) });
    });
    router.post("/realtime/ticket", auth, async (_req, res) => {
        res.set("Cache-Control", "no-store").json(await deps.tickets.issue(currentPlayer(res)));
    });
    return router;
}
