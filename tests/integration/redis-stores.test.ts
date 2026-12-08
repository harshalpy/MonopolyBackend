import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { createRedis } from "@/redis/client";
import { createJsonStore } from "@/redis/json-store";
import { afterAll, describe, expect, test } from "bun:test";
import { createTimerRepository } from "@/modules/game/repository/game";
import { createTicketRepository } from "@/realtime/repository/tickets";
import { createPublicRoomIndex } from "@/modules/rooms/repository/rooms";
import { createCoinQueue } from "@/modules/coin-tables/coin-tables.queue";
import { createDailyPuzzleRepository } from "@/modules/puzzles/repository/puzzles";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const redis = createRedis(env, createLogger(env));

const key = `it:json:${crypto.randomUUID()}`;

const listKey = `${key}:log`;

const matchId = `it-${crypto.randomUUID()}`;

afterAll(async () => {
    await redis.client.del(key);
    await redis.client.del(listKey);
    await redis.client.send("ZREM", ["game:timers", `${matchId}|turn|1`, `${matchId}|bot|2`]);
    await redis.client.send("ZREM", ["game:timers:leased", `${matchId}|turn|1`]);
    redis.close();
});

interface Named {
    version: number;
    name: string;
}

const named = (version: number, name: string): Named => ({ version, name });

describe("Redis JSON store", () => {
    const ttl = { ttlSeconds: 60 };
    test("creates once and only saves on the expected version", async () => {
        const store = createJsonStore(redis.client);
        expect(await store.compareAndSet(key, -1, named(1, "a"), ttl)).toBe(true);
        expect(await store.compareAndSet(key, -1, named(1, "b"), ttl)).toBe(false);
        expect(await store.compareAndSet(key, 1, named(2, "c"), ttl)).toBe(true);
        expect(await store.compareAndSet(key, 1, named(2, "stale"), ttl)).toBe(false);
        expect(await store.get<Named>(key)).toEqual(named(2, "c"));
    });
    test("appends to a list only when the swap wins, and creating clears it", async () => {
        const store = createJsonStore(redis.client);
        const append = (items: string[]) => ({ ...ttl, append: { key: listKey, items } });
        await redis.client.del(key);
        await redis.client.send("RPUSH", [listKey, "left-over"]);
        expect(await store.compareAndSet(key, -1, named(1, "a"), append(["e1", "e2"]))).toBe(true);
        expect(await store.compareAndSet(key, 5, named(6, "x"), append(["lost"]))).toBe(false);
        expect(await store.compareAndSet(key, 1, named(2, "b"), append(["e3"]))).toBe(true);
        expect(await store.list(listKey)).toEqual(["e1", "e2", "e3"]);
        const ttlLeft = Number(await redis.client.send("TTL", [listKey]));
        expect(ttlLeft).toBeGreaterThan(0);
        expect(ttlLeft).toBeLessThanOrEqual(60);
    });
    test("pushes batches longer than Lua's unpack limit", async () => {
        const store = createJsonStore(redis.client);
        const items = Array.from({ length: 2500 }, (_, i) => `e${i}`);
        await redis.client.del(key);
        expect(
            await store.compareAndSet(key, -1, named(1, "big"), {
                ...ttl,
                append: { key: listKey, items: [] },
            })
        ).toBe(true);
        expect(
            await store.compareAndSet(key, 1, named(2, "big"), {
                ...ttl,
                append: { key: listKey, items },
            })
        ).toBe(true);
        expect(await store.list(listKey)).toEqual(items);
    });
});
describe("Daily Deal puzzle store", () => {
    test("one instance holds the build lock, and a stored day reads back", async () => {
        const repo = createDailyPuzzleRepository(redis.client);
        const day = `it-${crypto.randomUUID()}`;
        try {
            expect(await repo.get(day)).toBeNull();
            const token = await repo.lock(day);
            expect(token).not.toBeNull();
            expect(await repo.lock(day)).toBeNull();
            await repo.unlock(day, "not-the-holder");
            expect(await repo.lock(day)).toBeNull();
            await repo.put(day, null);
            await repo.unlock(day, token ?? "");
            expect(await repo.get(day)).toEqual({ puzzle: null });
            expect(await repo.lock(day)).not.toBeNull();
        } finally {
            await redis.client.del(`daily:puzzle:${day}`, `daily:puzzle:${day}:lock`);
        }
    });
});
describe("timer repository", () => {
    const mine = (
        timers: {
            matchId: string;
        }[]
    ) => timers.filter((t) => t.matchId === matchId);
    test("leases each due timer to one worker and hands it out again only if not acked", async () => {
        const timers = createTimerRepository(redis.client);
        const turn = { matchId, kind: "turn" as const, token: "1" };
        await timers.schedule(turn, 1000);
        await timers.schedule({ matchId, kind: "bot", token: "2" }, Date.now() + 60000);
        expect(mine(await timers.claimDue(2000, 1000))).toEqual([turn]);
        expect(mine(await timers.claimDue(2500, 1000))).toEqual([]);
        expect(mine(await timers.claimDue(3000, 1000))).toEqual([turn]);
        await timers.ack(turn);
        expect(mine(await timers.claimDue(10000, 1000))).toEqual([]);
    });
});
describe("realtime tickets", () => {
    test("are single use", async () => {
        const tickets = createTicketRepository(redis.client);
        const player = { id: "p", name: "Felix", image: null, emailVerified: true };
        const ticket = await tickets.issue(player);
        expect(await tickets.redeem(ticket)).toEqual(player);
        expect(await tickets.redeem(ticket)).toBeNull();
        expect(await tickets.redeem("not-a-ticket")).toBeNull();
    });
});
describe("public room index", () => {
    test("lists codes newest first and forgets removed ones", async () => {
        const index = createPublicRoomIndex(redis.client);
        const [older, newer] = [`IT${Date.now() % 10000}A`, `IT${Date.now() % 10000}B`];
        await index.add(older, 4102444800000);
        await index.add(newer, 4102444800001);
        expect((await index.newest(2)).slice(0, 2)).toEqual([newer, older]);
        await index.remove(newer);
        await index.remove(older);
        expect(await index.newest(50)).not.toContain(newer);
    });
    test("prunes entries older than any live room", async () => {
        const index = createPublicRoomIndex(redis.client);
        const stale = `IT${Date.now() % 10000}S`;
        await index.add(stale, Date.now() - 7 * 60 * 60000);
        expect(await index.newest(1000)).not.toContain(stale);
    });
});
describe("Coin table queue", () => {
    const timing = () => Promise.resolve({ ticketTtlSeconds: 1800, pairWindowSeconds: 3600 });
    const rules = () => ({
        now: Date.now(),
        window: { points: 150, growthPerSecond: 5 },
        pairCapPerHour: 3,
    });
    test("claims a full table atomically, longest-waiting first, or nobody", async () => {
        const queue = createCoinQueue(createJsonStore(redis.client), redis.client, timing);
        const bucket = `it-${crypto.randomUUID()}`;
        const t = Date.now();
        await queue.enqueue(bucket, { playerId: "late", joinedAt: t + 30, rating: 1200 });
        await queue.enqueue(bucket, { playerId: "early", joinedAt: t + 10, rating: 1200 });
        expect(await queue.claim(bucket, 3, rules())).toEqual([]);
        expect(await queue.size(bucket)).toBe(2);
        await queue.enqueue(bucket, { playerId: "middle", joinedAt: t + 20, rating: 1200 });
        expect(await queue.claim(bucket, 3, rules())).toEqual([
            { playerId: "early", joinedAt: t + 10 },
            { playerId: "middle", joinedAt: t + 20 },
            { playerId: "late", joinedAt: t + 30 },
        ]);
        expect(await queue.size(bucket)).toBe(0);
    });
    test("drops players whose ticket has expired before seating a table", async () => {
        const queue = createCoinQueue(createJsonStore(redis.client), redis.client, timing);
        const bucket = `it-${crypto.randomUUID()}`;
        const t = Date.now();
        await queue.enqueue(bucket, { playerId: "ghost", joinedAt: t - 31 * 60000, rating: 1200 });
        await queue.enqueue(bucket, { playerId: "a", joinedAt: t, rating: 1200 });
        expect(await queue.size(bucket)).toBe(1);
        expect(await queue.claim(bucket, 2, rules())).toEqual([]);
        await queue.enqueue(bucket, { playerId: "b", joinedAt: t + 1, rating: 1200 });
        expect((await queue.claim(bucket, 2, rules())).map((w) => w.playerId)).toEqual(["a", "b"]);
    });
    test("the ticket lifetime comes from the timing it's given", async () => {
        const short = () => Promise.resolve({ ticketTtlSeconds: 60, pairWindowSeconds: 3600 });
        const queue = createCoinQueue(createJsonStore(redis.client), redis.client, short);
        const bucket = `it-${crypto.randomUUID()}`;
        await queue.enqueue(bucket, {
            playerId: "stale",
            joinedAt: Date.now() - 120000,
            rating: 1,
        });
        await queue.enqueue(bucket, { playerId: "fresh", joinedAt: Date.now(), rating: 1 });
        expect(await queue.size(bucket)).toBe(1);
        expect(
            Number(await redis.client.send("TTL", [`coin:rating:${bucket}`]))
        ).toBeLessThanOrEqual(60);
        await redis.client.del(`coin:queue:${bucket}`, `coin:rating:${bucket}`);
    });
});
