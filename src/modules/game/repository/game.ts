import type { RedisClient } from "bun";
import { withSystem } from "@/db/context";
import type { Database } from "@/db/client";
import { withTimeout } from "@/lib/with-timeout";
import type { JsonStore } from "@/redis/json-store";
import { seatTotals } from "@/modules/game/game.rules";
import { matches, matchEvents, matchPlayers } from "@/db/schema";
import type { Timer, TimerKind, MatchRecord, LoggedEvent } from "@/modules/game/game.types";

const MATCH_TTL_SECONDS = 24 * 60 * 60;

const EVENT_BATCH = 500;

const TIMERS_KEY = "game:timers";

const LEASED_KEY = "game:timers:leased";

export interface MatchStateRepository {
    get: (matchId: string) => Promise<MatchRecord | null>;
    create: (record: MatchRecord, batch: LoggedEvent[]) => Promise<boolean>;
    save: (record: MatchRecord, batch: LoggedEvent[]) => Promise<boolean>;
    log: (record: MatchRecord) => Promise<LoggedEvent[]>;
}

export function createMatchStateRepository(store: JsonStore): MatchStateRepository {
    const key = (id: string) => `match:${id}`;
    const logKey = (id: string) => `match:${id}:log`;
    const write = (record: MatchRecord, expected: number, batch: LoggedEvent[]) =>
        store.compareAndSet(key(record.matchId), expected, record, {
            ttlSeconds: MATCH_TTL_SECONDS,
            append: { key: logKey(record.matchId), items: batch.map((e) => JSON.stringify(e)) },
        });
    return {
        get: (id) => store.get<MatchRecord>(key(id)),
        create: (record, batch) => write(record, -1, batch),
        save: (record, batch) => write(record, record.version - 1, batch),
        async log(record) {
            const items = await store.list(logKey(record.matchId));
            return [...(record.log ?? []), ...items.map((item) => JSON.parse(item) as LoggedEvent)];
        },
    };
}

export interface TimerRepository {
    schedule: (timer: Timer, at: number) => Promise<void>;
    claimDue: (now: number, leaseMs: number) => Promise<Timer[]>;
    ack: (timer: Timer) => Promise<void>;
}

const encode = (t: Timer) => `${t.matchId}|${t.kind}|${t.token}`;

function decode(member: string): Timer | null {
    const [matchId, kind, ...rest] = member.split("|");
    if (!matchId || !kind) return null;
    return { matchId, kind: kind as TimerKind, token: rest.join("|") };
}

const CLAIM_DUE = `
    local expired = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
    for _, member in ipairs(expired) do
    redis.call('ZADD', KEYS[1], 'NX', ARGV[1], member)
    redis.call('ZREM', KEYS[2], member)
    end
    local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, ARGV[2])
    for _, member in ipairs(due) do
    redis.call('ZREM', KEYS[1], member)
    redis.call('ZADD', KEYS[2], ARGV[3], member)
    end
    return due
`;

export function createTimerRepository(client: RedisClient): TimerRepository {
    const ready = async () => {
        if (!client.connected) await client.connect();
    };
    return {
        async schedule(timer, at) {
            await ready();
            await withTimeout(
                client.send("ZADD", [TIMERS_KEY, String(at), encode(timer)]),
                2000,
                "Timer schedule"
            );
        },
        async claimDue(now, leaseMs) {
            await ready();
            const args = [CLAIM_DUE, "2", TIMERS_KEY, LEASED_KEY, String(now), "200"];
            const due: unknown = await withTimeout(
                client.send("EVAL", [...args, String(now + leaseMs)]),
                2000,
                "Timer poll"
            );
            return (Array.isArray(due) ? due.map(String) : []).flatMap((member) => {
                const timer = decode(member);
                return timer ? [timer] : [];
            });
        },
        async ack(timer) {
            await ready();
            await withTimeout(client.send("ZREM", [LEASED_KEY, encode(timer)]), 2000, "Timer ack");
        },
    };
}

export interface MatchHistoryRepository {
    saveFinished: (record: MatchRecord, log: LoggedEvent[], endedAt: number) => Promise<void>;
}

export function createMatchHistoryRepository(db: Database): MatchHistoryRepository {
    return {
        async saveFinished(record, log, endedAt) {
            const result = record.state.result;
            if (!result) return;
            const standings = new Map(result.standings.map((s) => [s.seat, s]));
            const ended = new Date(endedAt);
            const write = withSystem(db, "game.saveFinished", async (tx) => {
                const inserted = await tx
                    .insert(matches)
                    .values({
                        id: record.matchId,
                        roomCode: record.roomCode,
                        reason: result.reason,
                        winnerSeats: result.winnerSeats,
                        settings: record.settings,
                        turns: record.state.turn.number,
                        startedAt: new Date(record.startedAt),
                        endedAt: ended,
                        humanSeats: record.seats.filter((seat) => !seat.isBot).length,
                    })
                    .onConflictDoNothing()
                    .returning({ id: matches.id });
                if (inserted.length === 0) return;
                await tx.insert(matchPlayers).values(
                    record.seats.map((seat) => ({
                        matchId: record.matchId,
                        seat: seat.seat,
                        userId: seat.playerId,
                        displayName: seat.name,
                        isBot: seat.isBot,
                        won: result.winnerSeats.includes(seat.seat),
                        netWorth: standings.get(seat.seat)?.netWorth ?? 0,
                        completeSets: standings.get(seat.seat)?.completeSets ?? 0,
                        bank: standings.get(seat.seat)?.bank ?? 0,
                        ...seatTotals(log, seat.seat),
                        endedAt: ended,
                        away: !seat.isBot && seat.away,
                    }))
                );
                const rows = log.map(({ at, event }, seq) => ({
                    matchId: record.matchId,
                    seq,
                    type: event.type,
                    payload: event,
                    at: new Date(at),
                }));
                for (let start = 0; start < rows.length; start += EVENT_BATCH) {
                    await tx.insert(matchEvents).values(rows.slice(start, start + EVENT_BATCH));
                }
            });
            await withTimeout(write, 5000, "Match history write");
        },
    };
}
