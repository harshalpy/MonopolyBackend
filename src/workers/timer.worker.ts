import type { Logger } from "@/lib/logger";
import type { Timer } from "@/modules/game/game.types";
import type { GameService } from "@/modules/game/service/game";
import type { ConfigService } from "@/modules/config/service/config";
import type { TimerRepository } from "@/modules/game/repository/game";

async function eachBounded<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
    let next = 0;
    const lane = async () => {
        for (let item = items[next++]; item !== undefined; item = items[next++]) await work(item);
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, lane));
}

function byMatch(timers: Timer[]) {
    const groups = new Map<string, Timer[]>();
    for (const timer of timers)
        groups.set(timer.matchId, [...(groups.get(timer.matchId) ?? []), timer]);
    return [...groups.values()];
}

export function startTimerWorker(deps: {
    timers: TimerRepository;
    game: Pick<GameService, "handleTimer">;
    config: Pick<ConfigService, "get">;
    logger: Logger;
    intervalMs?: number;
}) {
    const warn = (what: string, extra: object) => (error: unknown) => {
        const message = error instanceof Error ? error.message : "unknown error";
        deps.logger.warn({ ...extra, err: { message } }, what);
    };

    async function fire(timer: Timer) {
        try {
            await deps.game.handleTimer(timer);
            await deps.timers.ack(timer);
        } catch (error) {
            warn("Game timer failed", { timer })(error);
        }
    }

    async function poll() {
        try {
            const { concurrency, leaseSeconds } = await deps.config.get("game.timerWorker");
            const due = await deps.timers.claimDue(Date.now(), leaseSeconds * 1000);
            await eachBounded(byMatch(due), concurrency, async (group) => {
                for (const timer of group) await fire(timer);
            });
        } catch (error) {
            warn("Timer poll failed", {})(error);
        }
    }

    let running: Promise<void> | null = null;
    const tick = () => {
        running ??= poll().finally(() => {
            running = null;
        });
        return running;
    };

    const handle = setInterval(() => void tick(), deps.intervalMs ?? 250);
    return {
        tick,
        async stop() {
            clearInterval(handle);
            await running;
        },
    };
}
