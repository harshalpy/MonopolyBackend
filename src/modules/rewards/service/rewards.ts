import { AppError } from "@/lib/errors";
import { DAY_MS, dayOf, startOfUtcDay } from "@/lib/time";
import type { ConfigService } from "@/modules/config/service/config";
import type { WalletRepository } from "@/modules/wallet/repository/wallet";
import { requireVerifiedEmail, type Player } from "@/modules/players/player";
import {
    LOGIN_REASON,
    MATCHES_REASON,
    type RewardsRepository,
} from "@/modules/rewards/repository/rewards";

export type RewardClaim =
    | {
          kind: "login";
      }
    | {
          kind: "matches";
          matches: number;
      };

interface Deps {
    repository: RewardsRepository;
    wallet: Pick<WalletRepository, "credit">;
    config: ConfigService;
    now?: () => number;
}

export function createRewardsService({ repository, wallet, config, now = Date.now }: Deps) {
    function today() {
        const start = new Date(startOfUtcDay(now()));
        return { day: dayOf(start), start, end: new Date(+start + DAY_MS) };
    }

    async function status(userId: string) {
        const { day, start, end } = today();
        const [login, milestones, played, claimed] = await Promise.all([
            config.get("rewards.dailyLogin"),
            config.get("rewards.dailyMatches"),
            repository.matchesBetween(userId, start, end),
            repository.claimed(userId, day),
        ]);
        const steps = [...milestones]
            .sort((a, b) => a.matches - b.matches)
            .map((m) => {
                const done = claimed.has(`${day}:${m.matches}`);
                return { ...m, claimed: done, ready: !done && played >= m.matches };
            });
        const loginReady = !claimed.has(day) && login.coins > 0;
        return {
            day,
            resetsAt: end.toISOString(),
            login: { coins: login.coins, claimed: claimed.has(day) },
            matches: { played, milestones: steps },
            ready: (loginReady ? 1 : 0) + steps.filter((s) => s.ready).length,
        };
    }

    async function claim(player: Pick<Player, "id" | "emailVerified">, request: RewardClaim) {
        requireVerifiedEmail(player);
        const userId = player.id;
        const current = await status(userId);
        if (request.kind === "login") {
            if (current.login.claimed) throw AppError.conflict("Today's login bonus is collected");
            await wallet.credit(userId, current.login.coins, LOGIN_REASON, current.day);
            return { coins: current.login.coins, rewards: await status(userId) };
        }
        const step = current.matches.milestones.find((m) => m.matches === request.matches);
        if (!step) throw new AppError(400, "VALIDATION_ERROR", "There's no such milestone today");
        if (!step.ready)
            throw AppError.conflict(
                step.claimed
                    ? "That milestone is collected"
                    : `Finish ${step.matches} matches today first`
            );
        await wallet.credit(userId, step.coins, MATCHES_REASON, `${current.day}:${step.matches}`);
        return { coins: step.coins, rewards: await status(userId) };
    }

    return { status, claim };
}

export type RewardsService = ReturnType<typeof createRewardsService>;
