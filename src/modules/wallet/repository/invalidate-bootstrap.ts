import type { WalletRepository } from "@/modules/wallet/repository/wallet";
import type { BootstrapCache } from "@/modules/me/repository/bootstrap-cache";

/** Drop cached /me/bootstrap after any ledger mutation that changes a player's balance. */
export function walletWithBootstrapInvalidation(
    wallet: WalletRepository,
    cache: Pick<BootstrapCache, "invalidate">
): WalletRepository {
    return {
        balance: (userId) => wallet.balance(userId),
        snapshot: (userId, day) => wallet.snapshot(userId, day),
        comebackClaimed: (userId, day) => wallet.comebackClaimed(userId, day),
        async credit(userId, coins, reason, referenceId) {
            await wallet.credit(userId, coins, reason, referenceId);
            if (coins > 0) await cache.invalidate(userId);
        },
        async claimComeback(userId, day, rule) {
            const granted = await wallet.claimComeback(userId, day, rule);
            if (granted) await cache.invalidate(userId);
            return granted;
        },
        async escrow(entries, referenceId) {
            const short = await wallet.escrow(entries, referenceId);
            if (short.length === 0 && entries.length > 0)
                await cache.invalidate(...entries.map((e) => e.userId));
            return short;
        },
        async payout(referenceId, plan) {
            await wallet.payout(referenceId, plan);
            await cache.invalidate(
                ...plan.credits.map((c) => c.userId),
                ...plan.shieldRefunds.map((r) => r.userId)
            );
        },
    };
}
