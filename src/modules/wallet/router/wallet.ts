import { Router } from "express";
import type { PlayerLookup } from "@/modules/players/player";
import type { WalletService } from "@/modules/wallet/service/wallet";
import { currentPlayer, requirePlayer } from "@/middleware/require-player";

export interface WalletHttpDependencies {
    lookupPlayer: PlayerLookup;
    wallet: WalletService;
}

export function walletRouter(deps: WalletHttpDependencies): Router {
    const router = Router();
    const auth = requirePlayer(deps.lookupPlayer);
    router.get("/me/wallet", auth, async (_req, res) => {
        res.set("Cache-Control", "no-store").json({
            wallet: await deps.wallet.walletOf(currentPlayer(res).id),
        });
    });
    router.post("/me/wallet/comeback", auth, async (_req, res) => {
        res.json({ wallet: await deps.wallet.claimComeback(currentPlayer(res)) });
    });
    return router;
}
