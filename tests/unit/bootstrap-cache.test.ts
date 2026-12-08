import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { createConfigService } from "@/modules/config/service/config";
import { createBootstrapService } from "@/modules/me/service/bootstrap";
import type { WalletRepository } from "@/modules/wallet/repository/wallet";
import type { BootstrapRepository } from "@/modules/me/repository/bootstrap";
import { memoryBootstrapCache } from "@/modules/me/repository/bootstrap-cache";
import { walletWithBootstrapInvalidation } from "@/modules/wallet/repository/invalidate-bootstrap";

const logger = createLogger(loadEnv({ ...baseEnvVars }));
const NOON = Date.parse("2026-10-21T12:00:00Z");

function repo(loads: { n: number }): BootstrapRepository {
    return {
        load: () => {
            loads.n += 1;
            return Promise.resolve({
                coins: 100 + loads.n,
                shields: 0,
                comebackClaimed: false,
                matches: 0,
                claimed: new Set<string>(),
            });
        },
    };
}

describe("bootstrap Redis TTL cache", () => {
    test("serves a cached payload until invalidate or TTL", async () => {
        const loads = { n: 0 };
        const cache = memoryBootstrapCache(60_000);
        const service = createBootstrapService({
            repository: repo(loads),
            config: createConfigService({ repository: configRows(), logger }),
            cache,
            now: () => NOON,
        });
        const first = await service.load("u1");
        const second = await service.load("u1");
        expect(loads.n).toBe(1);
        expect(second.wallet.coins).toBe(first.wallet.coins);
        await cache.invalidate("u1");
        const third = await service.load("u1");
        expect(loads.n).toBe(2);
        expect(third.wallet.coins).not.toBe(first.wallet.coins);
    });

    test("wallet credit and claimComeback drop the cached bootstrap", async () => {
        const cache = memoryBootstrapCache(60_000);
        const loads = { n: 0 };
        const service = createBootstrapService({
            repository: repo(loads),
            config: createConfigService({ repository: configRows(), logger }),
            cache,
            now: () => NOON,
        });
        await service.load("u1");
        expect(loads.n).toBe(1);

        const inner: WalletRepository = {
            balance: () => Promise.resolve({ coins: 0, shields: 0 }),
            snapshot: () => Promise.resolve({ coins: 0, shields: 0, comebackClaimed: false }),
            escrow: () => Promise.resolve([]),
            credit: () => Promise.resolve(),
            claimComeback: () => Promise.resolve(true),
            comebackClaimed: () => Promise.resolve(false),
            payout: () => Promise.resolve(),
        };
        const wallet = walletWithBootstrapInvalidation(inner, cache);
        await wallet.credit("u1", 50, "daily.login", "2026-10-21");
        await service.load("u1");
        expect(loads.n).toBe(2);

        await service.load("u1");
        expect(loads.n).toBe(2);
        await wallet.claimComeback("u1", "2026-10-21", { below: 100, coins: 200 });
        await service.load("u1");
        expect(loads.n).toBe(3);
    });

    test("escrow and payout invalidate every affected player", async () => {
        const cache = memoryBootstrapCache(60_000);
        await cache.set("a", {
            wallet: {
                coins: 1,
                shields: 0,
                comeback: { available: false, coins: 200, below: 100 },
            },
            rewards: {
                day: "2026-10-21",
                resetsAt: "2026-10-22T00:00:00.000Z",
                login: { coins: 200, claimed: false },
                matches: { played: 0, milestones: [] },
                ready: 1,
            },
        });
        await cache.set("b", {
            wallet: {
                coins: 2,
                shields: 0,
                comeback: { available: false, coins: 200, below: 100 },
            },
            rewards: {
                day: "2026-10-21",
                resetsAt: "2026-10-22T00:00:00.000Z",
                login: { coins: 200, claimed: false },
                matches: { played: 0, milestones: [] },
                ready: 1,
            },
        });
        const inner: WalletRepository = {
            balance: () => Promise.resolve({ coins: 0, shields: 0 }),
            snapshot: () => Promise.resolve({ coins: 0, shields: 0, comebackClaimed: false }),
            escrow: () => Promise.resolve([]),
            credit: () => Promise.resolve(),
            claimComeback: () => Promise.resolve(false),
            comebackClaimed: () => Promise.resolve(false),
            payout: () => Promise.resolve(),
        };
        const wallet = walletWithBootstrapInvalidation(inner, cache);
        await wallet.escrow(
            [
                { userId: "a", coins: 10 },
                { userId: "b", coins: 10 },
            ],
            "match-1"
        );
        expect(await cache.get("a")).toBeNull();
        expect(await cache.get("b")).toBeNull();
    });
});
