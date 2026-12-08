import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { loadEnv } from "@/config/env";
import { testDatabases } from "../helpers";
import { afterAll, describe, expect, test } from "bun:test";
import { createWalletRepository } from "@/modules/wallet/repository/wallet";
import { createDailyRepository } from "@/modules/puzzles/repository/puzzles";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const databases = testDatabases(env);

const userId = crypto.randomUUID();

const day = "2026-10-21";

afterAll(async () => {
    await databases.owner.db.delete(users).where(eq(users.id, userId));
    await databases.close();
});
describe("Daily Deal Coins", () => {
    test("a solve pays its Coins into the wallet exactly once", async () => {
        await databases.owner.db
            .insert(users)
            .values({ id: userId, name: "Coin test", email: `${userId}@test.local` });
        const daily = createDailyRepository(databases.app.db);
        const wallet = createWalletRepository(databases.app.db);
        expect(await wallet.balance(userId)).toEqual({ coins: 0, shields: 0 });
        expect(await daily.startAttempt(userId, day, 3)).toBe(1);
        const reward = {
            base: 3000,
            speed: 1000,
            streak: 750,
            shield: true,
            streakDay: 3,
            coins: 4750,
        };
        const solve = { attempt: 1, ms: 4000, line: ["bank"], reward };
        expect(await daily.recordSolve(userId, day, solve)).toBe(true);
        expect(await daily.recordSolve(userId, day, solve)).toBe(false);
        expect(await wallet.balance(userId)).toEqual({ coins: 4750, shields: 1 });
        expect(await daily.get(userId, day)).toMatchObject({ solved: true, coins: 4750, reward });
        expect(await daily.solvedDays(userId, "2026-01-01")).toEqual([day]);
        expect(await daily.startAttempt(userId, day, 3)).toBeNull();
    });
    test("Coin table entries are all-or-nothing, and a Shield refunds one lost entry", async () => {
        const wallet = createWalletRepository(databases.app.db);
        expect(await wallet.escrow([{ userId, coins: 99999 }], "m0")).toEqual([userId]);
        expect(await wallet.balance(userId)).toEqual({ coins: 4750, shields: 1 });
        expect(await wallet.escrow([{ userId, coins: 1000 }], "m1")).toEqual([]);
        expect(await wallet.escrow([{ userId, coins: 1000 }], "m1")).toEqual([]);
        expect(await wallet.balance(userId)).toEqual({ coins: 3750, shields: 1 });
        const refund = { credits: [], shieldRefunds: [{ userId, coins: 1000 }] };
        await wallet.payout("m1", refund);
        await wallet.payout("m1", refund);
        expect(await wallet.balance(userId)).toEqual({ coins: 4750, shields: 0 });
        await wallet.payout("m2", refund);
        expect(await wallet.balance(userId)).toEqual({ coins: 4750, shields: 0 });
        await wallet.credit(userId, 3000, "coinTable.win", "m3");
        await wallet.credit(userId, 3000, "coinTable.win", "m3");
        expect(await wallet.balance(userId)).toEqual({ coins: 7750, shields: 0 });
    });
    test("a Coin table payout is one transaction: a failing row rolls back every credit", async () => {
        const wallet = createWalletRepository(databases.app.db);
        const before = await wallet.balance(userId);
        const win = { userId, coins: 500, reason: "coinTable.win" };
        const ghost = { userId: crypto.randomUUID(), coins: 500, reason: "coinTable.win" };
        const failed = await wallet
            .payout("m4", { credits: [win, ghost], shieldRefunds: [] })
            .catch((e: unknown) => e);
        expect(failed).toBeInstanceOf(Error);
        expect(await wallet.balance(userId)).toEqual(before);
        await wallet.payout("m4", { credits: [win], shieldRefunds: [] });
        await wallet.payout("m4", { credits: [win], shieldRefunds: [] });
        expect((await wallet.balance(userId)).coins).toBe(before.coins + 500);
    });
});
