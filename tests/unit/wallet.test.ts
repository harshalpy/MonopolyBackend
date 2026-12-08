import request from "supertest";
import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { buildTestApp, baseEnvVars } from "../helpers";
import type { Player } from "@/modules/players/player";
import { createConfigService } from "@/modules/config/service/config";
import { createWalletService } from "@/modules/wallet/service/wallet";
import type { WalletRepository } from "@/modules/wallet/repository/wallet";

const felix: Player = { id: "u1", name: "Felix", image: null, emailVerified: true };

const logger = createLogger(loadEnv({ ...baseEnvVars }));

function walletApp(player: Player | null, coins: number) {
    const asked: string[] = [];
    let claimed = false;
    const wallet: WalletRepository = {
        balance: (userId) => {
            asked.push(userId);
            return Promise.resolve({ coins: claimed ? coins + 200 : coins, shields: 1 });
        },
        snapshot: (userId) => {
            asked.push(userId);
            return Promise.resolve({
                coins: claimed ? coins + 200 : coins,
                shields: 1,
                comebackClaimed: claimed,
            });
        },
        escrow: () => Promise.resolve([]),
        credit: () => Promise.resolve(),
        payout: () => Promise.resolve(),
        claimComeback: (_id, _day, rule) => {
            if (claimed || coins >= rule.below) return Promise.resolve(false);
            claimed = true;
            return Promise.resolve(true);
        },
        comebackClaimed: () => Promise.resolve(claimed),
    };
    const config = createConfigService({ repository: configRows(), logger });
    const app = buildTestApp({
        wallet: {
            lookupPlayer: () => Promise.resolve(player),
            wallet: createWalletService({ wallet, config }),
        },
    });
    return { app, asked };
}

describe("wallet", () => {
    test("GET /me/wallet needs a session and returns Coins, Shields, and the Comeback grant", async () => {
        const { app, asked } = walletApp(felix, 250);
        await request(walletApp(null, 0).app).get("/api/v1/me/wallet").expect(401);
        const res = await request(app).get("/api/v1/me/wallet").expect(200);
        expect(res.body).toEqual({
            wallet: {
                coins: 250,
                shields: 1,
                comeback: { available: false, coins: 200, below: 100 },
            },
        });
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(asked).toEqual(["u1"]);
    });
    test("the Comeback grant pays once a day while the balance is under 100", async () => {
        const { app } = walletApp(felix, 40);
        const first = await request(app).post("/api/v1/me/wallet/comeback").expect(200);
        expect(first.body.wallet).toMatchObject({ coins: 240, comeback: { available: false } });
        const again = await request(app).post("/api/v1/me/wallet/comeback").expect(409);
        expect(again.body.error.code).toBe("CONFLICT");
    });
    test("the Comeback grant needs a verified email", async () => {
        const { app } = walletApp({ ...felix, emailVerified: false }, 40);
        const res = await request(app).post("/api/v1/me/wallet/comeback").expect(403);
        expect(res.body.error).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
    });
});
