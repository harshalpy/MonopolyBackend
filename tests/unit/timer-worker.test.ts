import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import type { Timer } from "@/modules/game/game.types";
import { startTimerWorker } from "@/workers/timer.worker";
import { createConfigService } from "@/modules/config/service/config";
import type { TimerRepository } from "@/modules/game/repository/game";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const timer = (matchId: string, token: string): Timer => ({ matchId, kind: "bot", token });

function onceTimers(batch: Timer[]) {
    const acked: Timer[] = [];
    const leases: number[] = [];
    let pending = batch;
    const timers: TimerRepository = {
        schedule: () => Promise.resolve(),
        claimDue(_now, leaseMs) {
            leases.push(leaseMs);
            const out = pending;
            pending = [];
            return Promise.resolve(out);
        },
        ack: (t) => Promise.resolve(void acked.push(t)),
    };
    return { timers, acked, leases };
}

function worker(timers: TimerRepository, handleTimer: (t: Timer) => Promise<void>) {
    const config = createConfigService({
        repository: configRows({ "game.timerWorker": { concurrency: 2, leaseSeconds: 45 } }),
        logger,
    });
    return startTimerWorker({ timers, game: { handleTimer }, config, logger, intervalMs: 60000 });
}

describe("timer worker", () => {
    test("acks handled timers and leaves a failed one leased for a retry", async () => {
        const { timers, acked, leases } = onceTimers([timer("m1", "1"), timer("m2", "1")]);
        const w = worker(timers, (t) =>
            t.matchId === "m2" ? Promise.reject(new Error("Redis blinked")) : Promise.resolve()
        );
        await w.tick();
        await w.stop();
        expect(acked).toEqual([timer("m1", "1")]);
        expect(leases).toEqual([45000]);
    });
    test("runs different matches at once, up to the limit, and one match's timers in order", async () => {
        const batch = [
            timer("a", "1"),
            timer("b", "1"),
            timer("a", "2"),
            timer("c", "1"),
            timer("b", "2"),
        ];
        const { timers, acked } = onceTimers(batch);
        const order: string[] = [];
        let active = 0;
        let peak = 0;
        const busy = new Set<string>();
        const w = worker(timers, async (t) => {
            if (busy.has(t.matchId)) throw new Error(`match ${t.matchId} ran twice at once`);
            busy.add(t.matchId);
            active++;
            peak = Math.max(peak, active);
            await Bun.sleep(5);
            order.push(`${t.matchId}${t.token}`);
            active--;
            busy.delete(t.matchId);
        });
        await w.tick();
        await w.stop();
        expect(peak).toBe(2);
        expect(acked).toHaveLength(5);
        expect(order.indexOf("a1")).toBeLessThan(order.indexOf("a2"));
        expect(order.indexOf("b1")).toBeLessThan(order.indexOf("b2"));
    });
});
