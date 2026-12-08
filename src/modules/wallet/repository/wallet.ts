import type { Database } from "@/db/client";
import { currencyLedger } from "@/db/schema";
import { withTimeout } from "@/lib/with-timeout";
import { and, eq, sql, inArray } from "drizzle-orm";
import { withUser, withSystem, type Tx } from "@/db/context";

interface Wallet {
    coins: number;
    shields: number;
}

interface WalletSnapshot extends Wallet {
    comebackClaimed: boolean;
}

export interface WalletRepository {
    balance: (userId: string) => Promise<Wallet>;
    /** Balance + comeback flag in one RLS transaction (play hub / wallet GET). */
    snapshot: (userId: string, day: string) => Promise<WalletSnapshot>;
    escrow: (
        entries: {
            userId: string;
            coins: number;
        }[],
        referenceId: string
    ) => Promise<string[]>;
    credit: (userId: string, coins: number, reason: string, referenceId: string) => Promise<void>;
    claimComeback: (
        userId: string,
        day: string,
        rule: {
            below: number;
            coins: number;
        }
    ) => Promise<boolean>;
    comebackClaimed: (userId: string, day: string) => Promise<boolean>;
    payout: (referenceId: string, plan: PayoutPlan) => Promise<void>;
}

export interface PayoutPlan {
    credits: {
        userId: string;
        coins: number;
        reason: string;
    }[];
    shieldRefunds: {
        userId: string;
        coins: number;
    }[];
}

async function balanceOf(tx: Tx, userId: string): Promise<Wallet> {
    const rows = await tx
        .select({
            currency: currencyLedger.currency,
            total: sql<number>`coalesce(sum(${currencyLedger.delta}), 0)::int`,
        })
        .from(currencyLedger)
        .where(eq(currencyLedger.userId, userId))
        .groupBy(currencyLedger.currency);
    const total = (currency: string) => rows.find((r) => r.currency === currency)?.total ?? 0;
    return { coins: total("coins"), shields: total("shield") };
}

async function comebackClaimedOf(tx: Tx, userId: string, day: string): Promise<boolean> {
    const rows = await tx
        .select({ id: currencyLedger.id })
        .from(currencyLedger)
        .where(
            and(
                eq(currencyLedger.userId, userId),
                eq(currencyLedger.currency, "coins"),
                eq(currencyLedger.reason, "comeback"),
                eq(currencyLedger.referenceId, day)
            )
        )
        .limit(1);
    return rows.length > 0;
}

const lockSql = (userId: string) => sql`select pg_advisory_xact_lock(hashtext(${userId}))`;

async function useShield(
    tx: Tx,
    {
        userId,
        coins,
    }: {
        userId: string;
        coins: number;
    },
    referenceId: string
) {
    const [done] = await tx
        .select({ id: currencyLedger.id })
        .from(currencyLedger)
        .where(
            and(
                eq(currencyLedger.userId, userId),
                eq(currencyLedger.currency, "shield"),
                eq(currencyLedger.reason, "shield.used"),
                eq(currencyLedger.referenceId, referenceId)
            )
        );
    if (done || (await balanceOf(tx, userId)).shields <= 0) return;
    await tx.insert(currencyLedger).values([
        { userId, currency: "shield", delta: -1, reason: "shield.used", referenceId },
        { userId, delta: coins, reason: "coinTable.shieldRefund", referenceId },
    ]);
}

async function escrowIn(
    tx: Tx,
    entries: {
        userId: string;
        coins: number;
    }[],
    referenceId: string
): Promise<string[]> {
    const ids = [...new Set(entries.map((e) => e.userId))].sort();
    for (const id of ids) await tx.execute(lockSql(id));
    const paid = await tx
        .select({ userId: currencyLedger.userId })
        .from(currencyLedger)
        .where(
            and(
                inArray(currencyLedger.userId, ids),
                eq(currencyLedger.currency, "coins"),
                eq(currencyLedger.reason, "coinTable.entry"),
                eq(currencyLedger.referenceId, referenceId)
            )
        );
    if (paid.length > 0) return [];
    const short: string[] = [];
    for (const entry of entries) {
        const wallet = await balanceOf(tx, entry.userId);
        if (wallet.coins < entry.coins) short.push(entry.userId);
    }
    if (short.length > 0) return short;
    await tx.insert(currencyLedger).values(
        entries.map((entry) => ({
            userId: entry.userId,
            delta: -entry.coins,
            reason: "coinTable.entry",
            referenceId,
        }))
    );
    return [];
}

async function payoutIn(tx: Tx, referenceId: string, { credits, shieldRefunds }: PayoutPlan) {
    const ids = [...new Set(shieldRefunds.map((r) => r.userId))].sort();
    for (const id of ids) await tx.execute(lockSql(id));
    const rows = credits
        .filter((c) => c.coins > 0)
        .map((c) => ({ userId: c.userId, delta: c.coins, reason: c.reason, referenceId }));
    if (rows.length > 0) await tx.insert(currencyLedger).values(rows).onConflictDoNothing();
    for (const refund of shieldRefunds) await useShield(tx, refund, referenceId);
}

export function createWalletRepository(db: Database): WalletRepository {
    return {
        balance: (userId) =>
            withTimeout(
                withUser(db, userId, (tx) => balanceOf(tx, userId)),
                5000,
                "Wallet balance"
            ),
        snapshot: (userId, day) =>
            withTimeout(
                withUser(db, userId, async (tx) => {
                    const [balance, claimed] = await Promise.all([
                        balanceOf(tx, userId),
                        comebackClaimedOf(tx, userId, day),
                    ]);
                    return { ...balance, comebackClaimed: claimed };
                }),
                5000,
                "Wallet snapshot"
            ),
        escrow: (entries, referenceId) =>
            withTimeout(
                withSystem(db, "wallet.escrow", (tx) => escrowIn(tx, entries, referenceId)),
                5000,
                "Wallet escrow"
            ),
        async credit(userId, coins, reason, referenceId) {
            if (coins <= 0) return;
            await withTimeout(
                withSystem(db, "wallet.credit", (tx) =>
                    tx
                        .insert(currencyLedger)
                        .values({ userId, delta: coins, reason, referenceId })
                        .onConflictDoNothing()
                ),
                5000,
                "Wallet credit"
            );
        },
        claimComeback(userId, day, rule) {
            return withTimeout(
                withSystem(db, "wallet.comeback", async (tx) => {
                    await tx.execute(lockSql(userId));
                    if ((await balanceOf(tx, userId)).coins >= rule.below) return false;
                    const granted = await tx
                        .insert(currencyLedger)
                        .values({ userId, delta: rule.coins, reason: "comeback", referenceId: day })
                        .onConflictDoNothing()
                        .returning({ id: currencyLedger.id });
                    return granted.length > 0;
                }),
                5000,
                "Wallet comeback"
            );
        },
        async comebackClaimed(userId, day) {
            return withTimeout(
                withUser(db, userId, (tx) => comebackClaimedOf(tx, userId, day)),
                5000,
                "Wallet comeback check"
            );
        },
        payout: (referenceId, plan) =>
            withTimeout(
                withSystem(db, "wallet.payout", (tx) => payoutIn(tx, referenceId, plan)),
                5000,
                "Wallet payout"
            ),
    };
}
