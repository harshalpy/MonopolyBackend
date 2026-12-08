import { DAY_MS, dayOf, startOfUtcDay } from "@/lib/time";
import type { ConfigService } from "@/modules/config/service/config";
import type { BootstrapRepository } from "@/modules/me/repository/bootstrap";
import type { BootstrapCache, MeBootstrapPayload } from "@/modules/me/repository/bootstrap-cache";

interface Deps {
    repository: BootstrapRepository;
    config: ConfigService;
    cache?: BootstrapCache;
    now?: () => number;
}

export function createBootstrapService({ repository, config, cache, now = Date.now }: Deps) {
    async function loadFresh(userId: string): Promise<MeBootstrapPayload> {
        const start = new Date(startOfUtcDay(now()));
        const end = new Date(+start + DAY_MS);
        const day = dayOf(start);
        const [comeback, login, milestones, row] = await Promise.all([
            config.get("wallet.comeback"),
            config.get("rewards.dailyLogin"),
            config.get("rewards.dailyMatches"),
            repository.load(userId, day, start, end),
        ]);
        const available = !row.comebackClaimed && row.coins < comeback.below;
        const steps = [...milestones]
            .sort((a, b) => a.matches - b.matches)
            .map((m) => {
                const done = row.claimed.has(`${day}:${m.matches}`);
                return { ...m, claimed: done, ready: !done && row.matches >= m.matches };
            });
        const loginReady = !row.claimed.has(day) && login.coins > 0;
        return {
            wallet: {
                coins: row.coins,
                shields: row.shields,
                comeback: { available, coins: comeback.coins, below: comeback.below },
            },
            rewards: {
                day,
                resetsAt: end.toISOString(),
                login: { coins: login.coins, claimed: row.claimed.has(day) },
                matches: { played: row.matches, milestones: steps },
                ready: (loginReady ? 1 : 0) + steps.filter((s) => s.ready).length,
            },
        };
    }

    async function load(userId: string) {
        const hit = await cache?.get(userId);
        if (hit) return hit;
        const payload = await loadFresh(userId);
        await cache?.set(userId, payload);
        return payload;
    }

    return { load, invalidate: (...userIds: string[]) => cache?.invalidate(...userIds) };
}

export type BootstrapService = ReturnType<typeof createBootstrapService>;
