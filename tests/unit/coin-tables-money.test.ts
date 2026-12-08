import fc from "fast-check";
import { coinSetup } from "./coin-tables.fakes";
import { describe, expect, test } from "bun:test";
import type { Room } from "@/modules/rooms/rooms.types";
import type { MatchRecord } from "@/modules/game/game.types";
import { CONFIG_REGISTRY } from "@/modules/config/config.registry";

const TIERS = CONFIG_REGISTRY["coinTables.tiers"].default;

const FORMATS = CONFIG_REGISTRY["coinTables.formats"].default;

const PLAYERS = [0, 1, 2, 3, 4].map((n) => ({
    id: `u${n}`,
    name: `P${n}`,
    image: null,
    emailVerified: true,
}));

const funded = (coins: number) => Object.fromEntries(PLAYERS.map((p) => [p.id, coins]));

const OPEN = {
    "coinTables.ratingWindow": { points: 5000, growthPerSecond: 0 },
    "coinTables.pairCapPerHour": 100,
};

type Setup = ReturnType<typeof coinSetup>;

async function seatTable(ctx: Setup, tier: string, format: string, players: number) {
    let code = "";
    for (const player of PLAYERS.slice(0, players)) {
        const queue = await ctx.service.join(player, { tier, format });
        if (queue.status === "matched") code = queue.roomCode;
    }
    return ctx.rooms.get(code);
}

const outcome = fc.record({
    winner: fc.nat(4),
    tie: fc.boolean(),
    away: fc.array(fc.boolean(), { minLength: 5, maxLength: 5 }),
    shields: fc.array(fc.nat(2), { minLength: 5, maxLength: 5 }),
    order: fc.shuffledSubarray([0, 1, 2, 3, 4], { minLength: 5, maxLength: 5 }),
});

type Outcome = typeof outcome extends fc.Arbitrary<infer T> ? T : never;

function recordFor(room: Room, o: Outcome): MatchRecord {
    const n = room.seats.length;
    const teams = room.settings.teams ? [0, 1, 0, 1] : null;
    const first = o.winner % n;
    const winners = teams
        ? room.seats.map((s) => s.seat).filter((s) => teams[s] === teams[first])
        : o.tie
          ? [first, (first + 1) % n]
          : [first];
    return {
        matchId: room.matchId,
        seats: room.seats.map((s) => ({
            seat: s.seat,
            playerId: s.playerId,
            isBot: false,
            away: o.away[s.seat] ?? false,
        })),
        state: {
            settings: { teams },
            result: {
                reason: o.tie ? "timeUp" : "goal",
                winnerSeats: winners,
                standings: o.order.filter((s) => s < n).map((seat) => ({ seat })),
            },
        },
    } as unknown as MatchRecord;
}

const sumOf = (ctx: Setup, ref: string, reasons: string[]) =>
    ctx.money.ledger
        .filter((r) => r.ref === ref && r.currency === "coins" && reasons.includes(r.reason))
        .reduce((sum, r) => sum + r.delta, 0);

const allCoins = (ctx: Setup) => PLAYERS.reduce((sum, p) => sum + ctx.money.coins(p.id), 0);

const minted = (ctx: Setup) =>
    ctx.money.ledger
        .filter((r) => r.reason === "coinTable.shieldRefund")
        .reduce((sum, r) => sum + r.delta, 0);

describe("Coin table money invariants", () => {
    test("every tier and size: the pot is the entry times the seated players, all escrowed", async () => {
        for (const tier of TIERS)
            for (const format of FORMATS) {
                const ctx = coinSetup(funded(100000), OPEN);
                const room = await seatTable(ctx, tier.id, format.id, format.players);
                expect(room.seats).toHaveLength(format.players);
                expect(room.coinTable?.pot).toBe(tier.entry * room.seats.length);
                const escrowed = -sumOf(ctx, room.matchId ?? "", ["coinTable.entry"]);
                expect(escrowed).toBe(room.coinTable?.pot ?? -1);
            }
    });
    test("any entry from config: pot = entry × players", async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.constantFrom(...FORMATS),
                fc.integer({ min: 1, max: 1000000 }),
                async (format, entry) => {
                    const tiers = [{ id: "custom", name: "Custom", entry }];
                    const ctx = coinSetup(funded(1000000), {
                        ...OPEN,
                        "coinTables.tiers": tiers,
                    });
                    const room = await seatTable(ctx, "custom", format.id, format.players);
                    expect(room.coinTable?.pot).toBe(entry * format.players);
                    expect(allCoins(ctx)).toBe(5000000 - entry * format.players);
                }
            ),
            { numRuns: 50 }
        );
    });
    test("payouts sum to exactly the pot; Away seats never collect; Shields refund the entry", async () => {
        await fc.assert(
            fc.asyncProperty(
                fc.constantFrom(...TIERS),
                fc.constantFrom(...FORMATS),
                outcome,
                async (tier, format, o) => {
                    const ctx = coinSetup(funded(10000), OPEN);
                    for (const [i, n] of o.shields.entries()) ctx.money.give(`u${i}`, "shield", n);
                    const before = allCoins(ctx);
                    const room = await seatTable(ctx, tier.id, format.id, format.players);
                    const record = recordFor(room, o);
                    await ctx.service.settle(record, room);
                    const ref = record.matchId;
                    const pot = room.coinTable?.pot ?? -1;
                    expect(sumOf(ctx, ref, ["coinTable.win", "coinTable.void"])).toBe(pot);
                    const used = ctx.money.ledger.filter(
                        (r) => r.ref === ref && r.reason === "shield.used"
                    ).length;
                    expect(sumOf(ctx, ref, ["coinTable.shieldRefund"])).toBe(used * tier.entry);
                    expect(allCoins(ctx)).toBe(before + used * tier.entry);
                    const away = new Set(record.seats.filter((s) => s.away).map((s) => s.playerId));
                    const wins = ctx.money.ledger.filter((r) => r.reason === "coinTable.win");
                    expect(wins.filter((r) => away.has(r.userId))).toEqual([]);
                    if (away.size === room.seats.length) return;
                    const shares = wins.map((r) => r.delta);
                    expect(shares.length).toBeGreaterThan(0);
                    expect(Math.max(...shares) - Math.min(...shares)).toBeLessThan(shares.length);
                }
            ),
            { numRuns: 200 }
        );
    });
    test("Coins are conserved across matches, and settling twice pays nothing more", async () => {
        const match = fc.record({
            tier: fc.constantFrom(...TIERS),
            format: fc.constantFrom(...FORMATS),
            outcome,
            settles: fc.integer({ min: 1, max: 3 }),
        });
        await fc.assert(
            fc.asyncProperty(fc.array(match, { minLength: 1, maxLength: 8 }), async (matches) => {
                const ctx = coinSetup(funded(1000000), OPEN);
                for (const p of PLAYERS) ctx.money.give(p.id, "shield", 2);
                const start = allCoins(ctx);
                for (const m of matches) {
                    const room = await seatTable(ctx, m.tier.id, m.format.id, m.format.players);
                    const escrow = room.coinTable?.pot ?? 0;
                    expect(allCoins(ctx) + escrow).toBe(start + minted(ctx));
                    const record = recordFor(room, m.outcome);
                    await ctx.service.settle(record, room);
                    const rows = ctx.money.ledger.length;
                    for (let i = 1; i < m.settles; i++) await ctx.service.settle(record, room);
                    expect(ctx.money.ledger.length).toBe(rows);
                    expect(allCoins(ctx)).toBe(start + minted(ctx));
                    await ctx.rooms.setStatus(room.code, "finished", room.matchId);
                }
            }),
            { numRuns: 50 }
        );
    });
});
