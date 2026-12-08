import { dayOf } from "@/lib/time";
import { AppError } from "@/lib/errors";
import type { ConfigService } from "@/modules/config/service/config";
import type { WalletRepository } from "@/modules/wallet/repository/wallet";
import { requireVerifiedEmail, type Player } from "@/modules/players/player";

interface Deps {
    wallet: WalletRepository;
    config: ConfigService;
    now?: () => number;
}

export function createWalletService({ wallet, config, now = Date.now }: Deps) {
    async function walletOf(userId: string) {
        const day = dayOf(now());
        const [snap, rule] = await Promise.all([
            wallet.snapshot(userId, day),
            config.get("wallet.comeback"),
        ]);
        const available = !snap.comebackClaimed && snap.coins < rule.below;
        return {
            coins: snap.coins,
            shields: snap.shields,
            comeback: { available, coins: rule.coins, below: rule.below },
        };
    }

    async function claimComeback(player: Pick<Player, "id" | "emailVerified">) {
        requireVerifiedEmail(player);
        const rule = await config.get("wallet.comeback");
        if (!(await wallet.claimComeback(player.id, dayOf(now()), rule)))
            throw AppError.conflict(
                `The Comeback grant is for balances under ${rule.below} Coins, once a day`
            );
        return walletOf(player.id);
    }

    return { walletOf, claimComeback };
}

export type WalletService = ReturnType<typeof createWalletService>;
