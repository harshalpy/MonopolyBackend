import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";
import type { JsonStore } from "@/redis/json-store";

export interface QueueTicket {
    version: number;
    playerId: string;
    name: string;
    image: string | null;
    tier: string;
    format: string;
    joinedAt: number;
    rating: number;
    roomCode: string | null;
}

export interface Waiting {
    playerId: string;
    joinedAt: number;
}

interface ClaimRules {
    now: number;
    window: {
        points: number;
        growthPerSecond: number;
    };
    pairCapPerHour: number;
}

export interface CoinQueue {
    ticket: (playerId: string) => Promise<QueueTicket | null>;
    putTicket: (ticket: Omit<QueueTicket, "version">) => Promise<void>;
    removeTicket: (playerId: string) => Promise<void>;
    enqueue: (
        bucket: string,
        waiting: Waiting & {
            rating: number;
        }
    ) => Promise<void>;
    dequeue: (bucket: string, playerId: string) => Promise<void>;
    size: (bucket: string) => Promise<number>;
    claim: (bucket: string, count: number, rules: ClaimRules) => Promise<Waiting[]>;
    recordPairs: (playerIds: string[], matchId: string, at: number) => Promise<void>;
}

export interface QueueTiming {
    ticketTtlSeconds: number;
    pairWindowSeconds: number;
}

const CLAIM_SCAN = 64;

const PAIR_PREFIX = "coin:pair:";

const ticketKey = (playerId: string) => `coin:ticket:${playerId}`;

const queueKey = (bucket: string) => `coin:queue:${bucket}`;

const ratingKey = (bucket: string) => `coin:rating:${bucket}`;

const PAIR_KEY = `
local function pairKey(a, b)
    if a > b then a, b = b, a end
    return ARGV[1] .. a .. ':' .. b
end
`;

const CLAIM = `${PAIR_KEY}
local stale = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', '(' .. ARGV[3])
if #stale > 0 then
    redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', '(' .. ARGV[3])
    redis.call('HDEL', KEYS[2], unpack(stale))
end
local count = tonumber(ARGV[2])
if redis.call('ZCARD', KEYS[1]) < count then return {} end
local now, points, growth = tonumber(ARGV[4]), tonumber(ARGV[5]), tonumber(ARGV[6])
local cap, since = tonumber(ARGV[7]), ARGV[8]
local rows = redis.call('ZRANGE', KEYS[1], 0, tonumber(ARGV[9]) - 1, 'WITHSCORES')
local ids, joined, rating = {}, {}, {}
for i = 1, #rows, 2 do
    local id = rows[i]
    ids[#ids + 1] = id
    joined[id] = rows[i + 1]
    rating[id] = tonumber(redis.call('HGET', KEYS[2], id))
end
local function window(id)
    return points + growth * math.max(0, now - tonumber(joined[id])) / 1000
end
local memo = {}
local function fits(a, b)
    local key = pairKey(a, b)
    if memo[key] == nil then
        local ra, rb = rating[a], rating[b]
        local near = not ra or not rb or math.abs(ra - rb) <= math.max(window(a), window(b))
        memo[key] = near and redis.call('ZCOUNT', key, since, '+inf') < cap
    end
    return memo[key]
end
for anchor = 1, #ids do
    local group = { anchor }
    for j = 1, #ids do
        if #group == count then break end
        local ok = j ~= anchor
        for _, member in ipairs(group) do
            if ok and not fits(ids[member], ids[j]) then ok = false end
        end
        if ok then group[#group + 1] = j end
    end
    if #group == count then
        table.sort(group)
        local taken = {}
        for _, index in ipairs(group) do
            local id = ids[index]
            redis.call('ZREM', KEYS[1], id)
            redis.call('HDEL', KEYS[2], id)
            taken[#taken + 1] = id
            taken[#taken + 1] = joined[id]
        end
        return taken
    end
end
return {}
`;

const RECORD_PAIRS = `${PAIR_KEY}
for i = 6, #ARGV do
    for j = i + 1, #ARGV do
        local key = pairKey(ARGV[i], ARGV[j])
        redis.call('ZREMRANGEBYSCORE', key, '-inf', '(' .. ARGV[3])
        redis.call('ZADD', key, ARGV[2], ARGV[4])
        redis.call('PEXPIRE', key, ARGV[5])
    end
end
`;

export function createCoinQueue(
    store: JsonStore,
    client: RedisClient,
    timing: () => Promise<QueueTiming>
): CoinQueue {
    const staleBefore = async () => String(Date.now() - (await timing()).ticketTtlSeconds * 1000);
    const ready = async () => {
        if (!client.connected) await client.connect();
    };
    const send = async (command: string, args: string[], label: string) => {
        await ready();
        return withTimeout(client.send(command, args), 2000, label) as Promise<unknown>;
    };
    return {
        ticket: (playerId) => store.get<QueueTicket>(ticketKey(playerId)),
        async putTicket(ticket) {
            for (let attempt = 0; attempt < 5; attempt++) {
                const current = await store.get<QueueTicket>(ticketKey(ticket.playerId));
                const version = (current?.version ?? 0) + 1;
                const saved = await store.compareAndSet(
                    ticketKey(ticket.playerId),
                    current?.version ?? -1,
                    { ...ticket, version },
                    { ttlSeconds: (await timing()).ticketTtlSeconds }
                );
                if (saved) return;
            }
        },
        removeTicket: (playerId) => store.remove(ticketKey(playerId)),
        async enqueue(bucket, { playerId, joinedAt, rating }) {
            await send("HSET", [ratingKey(bucket), playerId, String(rating)], "Coin rating add");
            await send(
                "EXPIRE",
                [ratingKey(bucket), String((await timing()).ticketTtlSeconds)],
                "Coin rating ttl"
            );
            await send("ZADD", [queueKey(bucket), String(joinedAt), playerId], "Coin queue add");
        },
        async dequeue(bucket, playerId) {
            await send("ZREM", [queueKey(bucket), playerId], "Coin queue remove");
            await send("HDEL", [ratingKey(bucket), playerId], "Coin rating remove");
        },
        async size(bucket) {
            return Number(
                await send(
                    "ZCOUNT",
                    [queueKey(bucket), await staleBefore(), "+inf"],
                    "Coin queue size"
                )
            );
        },
        async claim(bucket, count, { now, window, pairCapPerHour }) {
            const { pairWindowSeconds } = await timing();
            const popped = await send(
                "EVAL",
                [
                    CLAIM,
                    "2",
                    queueKey(bucket),
                    ratingKey(bucket),
                    PAIR_PREFIX,
                    String(count),
                    await staleBefore(),
                    String(now),
                    String(window.points),
                    String(window.growthPerSecond),
                    String(pairCapPerHour),
                    String(now - pairWindowSeconds * 1000),
                    String(CLAIM_SCAN),
                ],
                "Coin queue claim"
            );
            if (!Array.isArray(popped)) return [];
            const waiting: Waiting[] = [];
            for (let i = 0; i + 1 < popped.length; i += 2)
                waiting.push({ playerId: String(popped[i]), joinedAt: Number(popped[i + 1]) });
            return waiting;
        },
        async recordPairs(playerIds, matchId, at) {
            if (playerIds.length < 2) return;
            const windowMs = (await timing()).pairWindowSeconds * 1000;
            await send(
                "EVAL",
                [
                    RECORD_PAIRS,
                    "0",
                    PAIR_PREFIX,
                    String(at),
                    String(at - windowMs),
                    matchId,
                    String(windowMs),
                    ...playerIds,
                ],
                "Coin pair record"
            );
        },
    };
}
