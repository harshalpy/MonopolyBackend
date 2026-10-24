import fc from "fast-check";
import { loadEnv } from "@/config/env";
import { testDatabases } from "../helpers";
import { createLogger } from "@/lib/logger";
import { createRedis } from "@/redis/client";
import { and, eq, inArray } from "drizzle-orm";
import { createJsonStore } from "@/redis/json-store";
import type { Room } from "@/modules/rooms/rooms.types";
import { afterAll, describe, expect, test } from "bun:test";
import type { MatchRecord } from "@/modules/game/game.types";
import { createRoomService } from "@/modules/rooms/service/rooms";
import { users, currencyLedger, coinTableRatings } from "@/db/schema";
import { createConfigService } from "@/modules/config/service/config";
import { createRoomRepository } from "@/modules/rooms/repository/rooms";
import { createCoinQueue } from "@/modules/coin-tables/coin-tables.queue";
import { createWalletRepository } from "@/modules/wallet/repository/wallet";
import { createCoinTableService } from "@/modules/coin-tables/service/coin-tables";
import { createRatingRepository } from "@/modules/coin-tables/repository/coin-tables";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const logger = createLogger(env);

const redis = createRedis(env, logger);

const databases = testDatabases(env);

const owner = databases.owner.db;

const store = createJsonStore(redis.client);

const timing = () => Promise.resolve({ ticketTtlSeconds: 1800, pairWindowSeconds: 3600 });

const queue = createCoinQueue(store, redis.client, timing);

const redisKeys = new Set<string>();

const userIds: string[] = [];

const id = () => {
    const value = crypto.randomUUID();
    userIds.push(value);
    return value;
};

const pairKey = (a: string, b: string) => `coin:pair:${[a, b].sort().join(":")}`;

const bucket = () => {
    const name = `it-${crypto.randomUUID()}`;
    redisKeys.add(`coin:queue:${name}`).add(`coin:rating:${name}`);
    return name;
};

const trackPairs = (ids: string[]) => {
    for (const [i, a] of ids.entries())
        for (const b of ids.slice(i + 1)) redisKeys.add(pairKey(a, b));
};

const rules = (now: number, pairCapPerHour = 3) => ({
    now,
    window: { points: 150, growthPerSecond: 5 },
    pairCapPerHour,
});

const names = (
    waiting: {
        playerId: string;
    }[],
    ids: Record<string, string>
) => waiting.map((w) => Object.keys(ids).find((k) => ids[k] === w.playerId));

afterAll(async () => {
    if (userIds.length > 0) await owner.delete(users).where(inArray(users.id, userIds));
    if (redisKeys.size > 0) await redis.client.del(...redisKeys);
    redis.close();
    await databases.close();
});
describe("Coin table matchmaking script", () => {
    test("skips players outside the rating window and keeps join order otherwise", async () => {
        const b = bucket();
        const t = Date.now();
        const ids = { a: id(), far: id(), c: id(), d: id() };
        const ratings = { a: 1200, far: 2000, c: 1200, d: 1250 };
        for (const [i, name] of (["a", "far", "c", "d"] as const).entries())
            await queue.enqueue(b, { playerId: ids[name], joinedAt: t + i, rating: ratings[name] });
        expect(names(await queue.claim(b, 3, rules(t)), ids)).toEqual(["a", "c", "d"]);
        expect(await queue.size(b)).toBe(1);
    });
    test("widens the window with the longer wait, and a player without a rating fits anyone", async () => {
        const b = bucket();
        const t = Date.now();
        const ids = { a: id(), b: id(), c: id() };
        await queue.enqueue(b, { playerId: ids.a, joinedAt: t, rating: 1200 });
        await queue.enqueue(b, { playerId: ids.b, joinedAt: t + 1, rating: 1200 });
        await queue.enqueue(b, { playerId: ids.c, joinedAt: t + 2, rating: 1650 });
        expect(await queue.claim(b, 3, rules(t + 59000))).toEqual([]);
        expect(names(await queue.claim(b, 3, rules(t + 61000)), ids)).toEqual(["a", "b", "c"]);
        const again = bucket();
        await queue.enqueue(again, { playerId: ids.a, joinedAt: t, rating: 1200 });
        await queue.enqueue(again, { playerId: ids.c, joinedAt: t + 2, rating: 4000 });
        await redis.client.send("HDEL", [`coin:rating:${again}`, ids.c]);
        expect(names(await queue.claim(again, 2, rules(t)), ids)).toEqual(["a", "c"]);
    });
    test("skips a capped pair for the next candidate until the hour has passed", async () => {
        const b = bucket();
        const t = Date.now();
        const ids = { x: id(), y: id(), z: id(), w: id(), v: id() };
        trackPairs(Object.values(ids));
        await queue.recordPairs([ids.x, ids.y, ids.z], "m1", t);
        await queue.recordPairs([ids.x, ids.y, ids.z], "m1", t);
        expect(await redis.client.send("ZCARD", [pairKey(ids.x, ids.y)])).toBe(1);
        const ttl = Number(await redis.client.send("PTTL", [pairKey(ids.x, ids.y)]));
        expect(ttl).toBeGreaterThan(3500000);
        expect(ttl).toBeLessThanOrEqual(3600000);
        for (const [i, name] of (["x", "y", "z", "w"] as const).entries())
            await queue.enqueue(b, { playerId: ids[name], joinedAt: t + i, rating: 1200 });
        expect(await queue.claim(b, 3, rules(t, 1))).toEqual([]);
        expect(await queue.claim(b, 3, rules(t, 2))).toHaveLength(3);
        await queue.dequeue(b, ids.w);
        await queue.enqueue(b, { playerId: ids.v, joinedAt: t + 5, rating: 1200 });
        await queue.enqueue(b, { playerId: ids.y, joinedAt: t + 6, rating: 1200 });
        await queue.enqueue(b, { playerId: ids.z, joinedAt: t + 7, rating: 1200 });
        expect(await queue.claim(b, 3, rules(t, 1))).toEqual([]);
        const left = (await queue.claim(b, 3, rules(t + 60 * 60000 + 1, 1))).map((w) => w.playerId);
        expect(left.sort()).toEqual([ids.v, ids.y, ids.z].sort());
    });
});

const wallet = createWalletRepository(databases.app.db);

const ratings = createRatingRepository(databases.app.db);

async function addPlayers(count: number, coins: number) {
    const ids = Array.from({ length: count }, id);
    await owner
        .insert(users)
        .values(ids.map((u) => ({ id: u, name: "Coin table test", email: `${u}@test.local` })));
    for (const u of ids) await wallet.credit(u, coins, "it.seed", u);
    return ids;
}

const coins = async (ids: string[]) =>
    (await Promise.all(ids.map((u) => wallet.balance(u)))).reduce((s, w) => s + w.coins, 0);

function serviceFor(tier: string) {
    const config = createConfigService({
        repository: {
            loadGlobal: () =>
                Promise.resolve(
                    new Map([["coinTables.tiers", [{ id: tier, name: "IT", entry: 1000 }]]])
                ),
        },
        logger,
    });
    const rooms = createRoomService({ repository: createRoomRepository(store), config });
    const coinTables = createCoinTableService({
        queue,
        rooms,
        wallet,
        ratings,
        config,
        logger,
        startMatch: () => Promise.resolve(),
    });
    return { rooms, coinTables };
}

const letters = () =>
    Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) =>
        String.fromCharCode(97 + (n % 26))
    ).join("");

function record(matchId: string, ids: string[], winners: number[], away: number[] = []) {
    return {
        matchId,
        seats: ids.map((playerId, seat) => ({
            seat,
            playerId,
            isBot: false,
            away: away.includes(seat),
        })),
        state: {
            settings: { teams: null },
            result: {
                reason: "goal",
                winnerSeats: winners,
                standings: ids.map((_, seat) => ({ seat })),
            },
        },
    } as unknown as MatchRecord;
}

describe("Coin table settlement (PostgreSQL + Redis)", () => {
    test("seats, pays the pot once under concurrent duplicate settles, and rates once", async () => {
        const tier = letters();
        const { rooms, coinTables } = serviceFor(tier);
        const ids = await addPlayers(3, 5000);
        trackPairs(ids);
        redisKeys.add(`coin:queue:${tier}:3x`).add(`coin:rating:${tier}:3x`);
        for (const u of ids) redisKeys.add(`coin:ticket:${u}`);
        let code = "";
        for (const u of ids) {
            const queued = await coinTables.join(
                { id: u, name: "P", image: null, emailVerified: true },
                { tier, format: "3x" }
            );
            if (queued.status === "matched") code = queued.roomCode;
        }
        redisKeys.add(`room:${code}`);
        const room: Room = await rooms.get(code);
        const matchId = room.matchId ?? "";
        expect(room.coinTable?.pot).toBe(3000);
        expect(await coins(ids)).toBe(12000);
        expect(await redis.client.send("ZCARD", [pairKey(ids[0] ?? "", ids[1] ?? "")])).toBe(1);
        const finished = record(
            matchId,
            room.seats.map((s) => s.playerId ?? ""),
            [1]
        );
        await Promise.all([coinTables.settle(finished, room), coinTables.settle(finished, room)]);
        await coinTables.settle(finished, room);
        expect(await coins(ids)).toBe(15000);
        const winner = finished.seats[1]?.playerId ?? "";
        expect((await wallet.balance(winner)).coins).toBe(7000);
        const wins = await owner
            .select()
            .from(currencyLedger)
            .where(
                and(
                    eq(currencyLedger.referenceId, matchId),
                    eq(currencyLedger.reason, "coinTable.win")
                )
            );
        expect(wins).toHaveLength(1);
        const rated = await owner
            .select()
            .from(coinTableRatings)
            .where(eq(coinTableRatings.matchId, matchId));
        expect(rated).toHaveLength(3);
        const now = await ratings.ratings(
            finished.seats.map((s) => s.playerId ?? ""),
            1200
        );
        expect([...now.values()]).toEqual([1200, 1216, 1184]);
    });
    test("Coins are conserved across settled matches: balances move only by Shield refunds", async () => {
        const ids = await addPlayers(4, 100000);
        for (const u of ids)
            await owner.insert(currencyLedger).values({
                userId: u,
                currency: "shield",
                delta: 1,
                reason: "it.seed",
                referenceId: u,
            });
        const { coinTables } = serviceFor(letters());
        const start = await coins(ids);
        let minted = 0;
        await fc.assert(
            fc.asyncProperty(
                fc.integer({ min: 2, max: 4 }),
                fc.nat(3),
                fc.array(fc.nat(3), { maxLength: 3 }),
                async (players, winner, away) => {
                    const seated = ids.slice(0, players);
                    const matchId = crypto.randomUUID();
                    expect(
                        await wallet.escrow(
                            seated.map((u) => ({ userId: u, coins: 1000 })),
                            matchId
                        )
                    ).toEqual([]);
                    const room = {
                        coinTable: { tier: "it", format: "it", entry: 1000, pot: 1000 * players },
                    } as Room;
                    const done = record(matchId, seated, [winner % players], away);
                    const before = await coins(ids);
                    await coinTables.settle(done, room);
                    await coinTables.settle(done, room);
                    const refunds = await owner
                        .select({ delta: currencyLedger.delta })
                        .from(currencyLedger)
                        .where(
                            and(
                                eq(currencyLedger.referenceId, matchId),
                                eq(currencyLedger.reason, "coinTable.shieldRefund")
                            )
                        );
                    const refunded = refunds.reduce((s, r) => s + r.delta, 0);
                    minted += refunded;
                    expect(await coins(ids)).toBe(before + 1000 * players + refunded);
                }
            ),
            { numRuns: 15 }
        );
        expect(await coins(ids)).toBe(start + minted);
    });
});
