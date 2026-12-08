import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { createConfigService } from "@/modules/config/service/config";
import type { ConfigRepository } from "@/modules/config/repository/config";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

describe("config service", () => {
    test("invalidate drops the 15 s cache so the next read sees the shared snapshot", async () => {
        let attempts = 2;
        const repository: ConfigRepository = {
            loadGlobal: () => Promise.resolve(new Map([["daily.attempts", attempts]])),
        };
        const config = createConfigService({ repository, logger });
        expect(await config.get("daily.attempts")).toBe(2);
        attempts = 4;
        expect(await config.get("daily.attempts")).toBe(2);
        config.invalidate();
        expect(await config.get("daily.attempts")).toBe(4);
    });
    test("a load that started before a reload message doesn't keep its stale rows", async () => {
        const loads: ((rows: Map<string, unknown>) => void)[] = [];
        const repository: ConfigRepository = {
            loadGlobal: () => new Promise((resolve) => loads.push(resolve)),
        };
        const config = createConfigService({ repository, logger });
        const stale = config.get("daily.attempts");
        config.invalidate();
        const fresh = config.get("daily.attempts");
        loads[0]?.(new Map([["daily.attempts", 1]]));
        loads[1]?.(new Map([["daily.attempts", 7]]));
        expect(await stale).toBe(1);
        expect(await fresh).toBe(7);
        expect(await config.get("daily.attempts")).toBe(7);
        expect(loads).toHaveLength(2);
    });
    test("server timings and list sizes: defaults, valid overrides, invalid rows ignored", async () => {
        const read = (rows: [string, unknown][]) =>
            createConfigService({
                repository: { loadGlobal: () => Promise.resolve(new Map(rows)) },
                logger,
            });
        const defaults = read([]);
        expect(await defaults.get("game.timerWorker")).toEqual({
            concurrency: 8,
            leaseSeconds: 30,
        });
        expect(await defaults.get("rooms.lobbyGraceSeconds")).toBe(15);
        expect(await defaults.get("rooms.publicListSize")).toBe(30);
        expect(await defaults.get("coinTables.ticketTtlSeconds")).toBe(1800);
        expect(await defaults.get("coinTables.pairWindowSeconds")).toBe(3600);
        expect(await defaults.get("progress.maxPins")).toBe(3);
        const tuned = read([
            ["game.timerWorker", { concurrency: 2, leaseSeconds: 60 }],
            ["rooms.lobbyGraceSeconds", 5],
            ["coinTables.ticketTtlSeconds", 600],
        ]);
        expect(await tuned.get("game.timerWorker")).toEqual({ concurrency: 2, leaseSeconds: 60 });
        expect(await tuned.get("rooms.lobbyGraceSeconds")).toBe(5);
        expect(await tuned.get("coinTables.ticketTtlSeconds")).toBe(600);
        const invalid = read([
            ["game.timerWorker", { concurrency: 0, leaseSeconds: 60 }],
            ["rooms.publicListSize", 1000],
            ["coinTables.pairWindowSeconds", "an hour"],
        ]);
        expect(await invalid.get("game.timerWorker")).toEqual({ concurrency: 8, leaseSeconds: 30 });
        expect(await invalid.get("rooms.publicListSize")).toBe(30);
        expect(await invalid.get("coinTables.pairWindowSeconds")).toBe(3600);
    });
    test("falls back to registry defaults for bad rows and when the store is down", async () => {
        const bad = createConfigService({
            repository: { loadGlobal: () => Promise.resolve(new Map([["daily.attempts", "x"]])) },
            logger,
        });
        expect(await bad.get("daily.attempts")).toBe(3);
        const down = createConfigService({
            repository: { loadGlobal: () => Promise.reject(new Error("down")) },
            logger,
        });
        expect(await down.get("rateLimit.playerPerMinute")).toBe(600);
    });
});
