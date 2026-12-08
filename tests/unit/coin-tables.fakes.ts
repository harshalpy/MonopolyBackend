import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { createRoomService } from "@/modules/rooms/service/rooms";
import { configRows, memoryStore, memoryCoinQueue } from "./fakes";
import { createConfigService } from "@/modules/config/service/config";
import { createRoomRepository } from "@/modules/rooms/repository/rooms";
import type { WalletRepository } from "@/modules/wallet/repository/wallet";
import { createCoinTableService } from "@/modules/coin-tables/service/coin-tables";
import type { RatingRepository } from "@/modules/coin-tables/repository/coin-tables";

export const logger = createLogger(loadEnv({ ...baseEnvVars }));

interface Row {
    userId: string;
    currency: "coins" | "shield";
    delta: number;
    reason: string;
    ref: string;
}

function memoryWallet(start: Record<string, number> = {}) {
    const ledger: Row[] = Object.entries(start).map(([userId, delta]) => ({
        userId,
        currency: "coins",
        delta,
        reason: "seed",
        ref: "seed",
    }));
    const total = (userId: string, currency: Row["currency"]) =>
        ledger
            .filter((r) => r.userId === userId && r.currency === currency)
            .reduce((sum, r) => sum + r.delta, 0);
    const has = (row: Omit<Row, "delta">) =>
        ledger.some(
            (r) =>
                r.userId === row.userId &&
                r.currency === row.currency &&
                r.reason === row.reason &&
                r.ref === row.ref
        );
    const insert = (row: Row) => {
        if (has(row)) return false;
        ledger.push(row);
        return true;
    };
    const failNextPayout = { armed: false };
    const wallet: WalletRepository = {
        balance: (id) =>
            Promise.resolve({ coins: total(id, "coins"), shields: total(id, "shield") }),
        snapshot: (id) =>
            Promise.resolve({
                coins: total(id, "coins"),
                shields: total(id, "shield"),
                comebackClaimed: false,
            }),
        escrow(entries, ref) {
            const paid = (userId: string) =>
                has({ userId, currency: "coins", reason: "coinTable.entry", ref });
            if (entries.some((e) => paid(e.userId))) return Promise.resolve([]);
            const short = entries.filter((e) => total(e.userId, "coins") < e.coins);
            if (short.length > 0) return Promise.resolve(short.map((e) => e.userId));
            for (const e of entries)
                insert({
                    ...e,
                    currency: "coins",
                    delta: -e.coins,
                    reason: "coinTable.entry",
                    ref,
                });
            return Promise.resolve([]);
        },
        credit(userId, coins, reason, ref) {
            if (coins > 0) insert({ userId, currency: "coins", delta: coins, reason, ref });
            return Promise.resolve();
        },
        claimComeback: () => Promise.resolve(false),
        comebackClaimed: () => Promise.resolve(false),
        payout(ref, { credits, shieldRefunds }) {
            if (failNextPayout.armed) {
                failNextPayout.armed = false;
                return Promise.reject(new Error("The database went away mid-payout"));
            }
            for (const c of credits)
                if (c.coins > 0)
                    insert({
                        userId: c.userId,
                        currency: "coins",
                        delta: c.coins,
                        reason: c.reason,
                        ref,
                    });
            for (const { userId, coins } of shieldRefunds) {
                if (has({ userId, currency: "shield", reason: "shield.used", ref })) continue;
                if (total(userId, "shield") <= 0) continue;
                insert({ userId, currency: "shield", delta: -1, reason: "shield.used", ref });
                insert({
                    userId,
                    currency: "coins",
                    delta: coins,
                    reason: "coinTable.shieldRefund",
                    ref,
                });
            }
            return Promise.resolve();
        },
    };
    const give = (userId: string, currency: Row["currency"], delta: number) =>
        void ledger.push({ userId, currency, delta, reason: "seed", ref: crypto.randomUUID() });
    const coins = (userId: string) => total(userId, "coins");
    return { wallet, ledger, give, coins, failNextPayout };
}

function memoryRatings() {
    const rows: {
        userId: string;
        matchId: string;
        rating: number;
    }[] = [];
    const latest = (ids: string[], initial: number) =>
        new Map(ids.map((id) => [id, rows.findLast((r) => r.userId === id)?.rating ?? initial]));
    const ratings: RatingRepository = {
        ratings: (ids, initial) => Promise.resolve(latest(ids, initial)),
        rate({ matchId, userIds, initial }, next) {
            if (rows.some((r) => r.matchId === matchId)) return Promise.resolve(false);
            const current = latest(userIds, initial);
            const updated = next(current);
            for (const userId of userIds)
                rows.push({ userId, matchId, rating: updated.get(userId) ?? initial });
            return Promise.resolve(true);
        },
    };
    const set = (userId: string, rating: number) =>
        void rows.push({ userId, matchId: crypto.randomUUID(), rating });
    return { ratings, rows, set };
}

export function coinSetup(start: Record<string, number> = {}, rows: Record<string, unknown> = {}) {
    const config = createConfigService({ repository: configRows(rows), logger });
    const rooms = createRoomService({ repository: createRoomRepository(memoryStore()), config });
    const money = memoryWallet(start);
    const rated = memoryRatings();
    const queue = memoryCoinQueue();
    const started: string[] = [];
    const clock = { now: 1000 };
    const service = createCoinTableService({
        queue,
        rooms,
        wallet: money.wallet,
        ratings: rated.ratings,
        config,
        logger,
        startMatch: (room) => Promise.resolve(void started.push(room.code)),
        now: () => clock.now,
    });
    return { service, rooms, money, rated, queue, started, clock };
}
