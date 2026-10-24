import sharp from "sharp";
import type { Puzzle } from "@/modules/puzzles/puzzles.types";
import type { JsonStore, Versioned } from "@/redis/json-store";
import type { PublicRoomIndex } from "@/modules/rooms/repository/rooms";
import type { ConfigRepository } from "@/modules/config/repository/config";
import type { Timer, MatchRecord, LoggedEvent } from "@/modules/game/game.types";
import type { DailyPuzzleRepository } from "@/modules/puzzles/repository/puzzles";
import type { TimerRepository, MatchHistoryRepository } from "@/modules/game/repository/game";
import type { CoinQueue, QueueTicket, Waiting } from "@/modules/coin-tables/coin-tables.queue";

export async function photoDataUrl(width = 900, height = 600, shade = 40) {
    const bytes = await sharp({
        create: { width, height, channels: 3, background: { r: shade, g: 120, b: 200 } },
    })
        .jpeg()
        .withExif({ IFD0: { Make: "Phone", Copyright: "GPS 51.5N 0.12W" } })
        .toBuffer();
    return `data:image/jpeg;base64,${bytes.toString("base64")}`;
}

export function memoryStore(): JsonStore & {
    data: Map<string, string>;
    lists: Map<string, string[]>;
} {
    const data = new Map<string, string>();
    const lists = new Map<string, string[]>();
    return {
        data,
        lists,
        get: <T extends Versioned>(key: string) => {
            const raw = data.get(key);
            return Promise.resolve(raw ? (JSON.parse(raw) as T) : null);
        },
        compareAndSet(key, expected, value, { append }) {
            const raw = data.get(key);
            const current = raw ? (JSON.parse(raw) as Versioned).version : -1;
            if (current !== expected) return Promise.resolve(false);
            data.set(key, JSON.stringify(value));
            if (append) {
                const before = expected === -1 ? [] : (lists.get(append.key) ?? []);
                lists.set(append.key, [...before, ...append.items]);
            }
            return Promise.resolve(true);
        },
        list: (key) => Promise.resolve([...(lists.get(key) ?? [])]),
        remove(key) {
            data.delete(key);
            return Promise.resolve();
        },
    };
}

export function memoryTimers(): TimerRepository & {
    due: {
        timer: Timer;
        at: number;
    }[];
} {
    const due: {
        timer: Timer;
        at: number;
    }[] = [];
    return {
        due,
        schedule(timer, at) {
            due.push({ timer, at });
            return Promise.resolve();
        },
        claimDue(now) {
            const ready = due.filter((d) => d.at <= now).sort((a, b) => a.at - b.at);
            for (const item of ready) due.splice(due.indexOf(item), 1);
            return Promise.resolve(ready.map((d) => d.timer));
        },
        ack: () => Promise.resolve(),
    };
}

export function memoryHistory(): MatchHistoryRepository & {
    saved: {
        record: MatchRecord;
        log: LoggedEvent[];
    }[];
} {
    const saved: {
        record: MatchRecord;
        log: LoggedEvent[];
    }[] = [];
    return {
        saved,
        saveFinished(record, log) {
            if (!saved.some((s) => s.record.matchId === record.matchId))
                saved.push({ record, log });
            return Promise.resolve();
        },
    };
}

export function memoryDailyPuzzles(): DailyPuzzleRepository & {
    puzzles: Map<string, Puzzle | null>;
    locks: Map<string, string>;
} {
    const puzzles = new Map<string, Puzzle | null>();
    const locks = new Map<string, string>();
    return {
        puzzles,
        locks,
        get: (day) => {
            const puzzle = puzzles.get(day);
            return Promise.resolve(puzzle === undefined ? null : { puzzle });
        },
        put: (day, puzzle) => Promise.resolve(void puzzles.set(day, puzzle)),
        lock(day) {
            if (locks.has(day)) return Promise.resolve(null);
            const token = crypto.randomUUID();
            locks.set(day, token);
            return Promise.resolve(token);
        },
        unlock(day, token) {
            if (locks.get(day) === token) locks.delete(day);
            return Promise.resolve();
        },
    };
}

export function configRows(rows: Record<string, unknown> = {}): ConfigRepository {
    return { loadGlobal: () => Promise.resolve(new Map(Object.entries(rows))) };
}

export function memoryPublicIndex(): PublicRoomIndex {
    const codes = new Map<string, number>();
    return {
        add: (code, at) => Promise.resolve(void codes.set(code, at)),
        remove: (code) => Promise.resolve(void codes.delete(code)),
        newest: (limit) =>
            Promise.resolve(
                [...codes.entries()]
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, limit)
                    .map(([code]) => code)
            ),
    };
}

type Rated = Waiting & {
    rating: number;
};

function pickTable(waiting: Rated[], count: number, fits: (a: Rated, b: Rated) => boolean) {
    for (const anchor of waiting) {
        const group = [anchor];
        for (const candidate of waiting) {
            if (group.length === count) break;
            if (candidate !== anchor && group.every((member) => fits(member, candidate)))
                group.push(candidate);
        }
        if (group.length === count) return waiting.filter((w) => group.includes(w));
    }
    return [];
}

export function memoryCoinQueue(): CoinQueue & {
    pairs: Map<string, number[]>;
} {
    const tickets = new Map<string, QueueTicket>();
    const buckets = new Map<string, Rated[]>();
    const pairs = new Map<string, number[]>();
    const pairKey = (a: string, b: string) => [a, b].sort().join(":");
    const bucket = (key: string) => buckets.get(key) ?? [];
    return {
        pairs,
        ticket: (id) => Promise.resolve(tickets.get(id) ?? null),
        putTicket: (ticket) =>
            Promise.resolve(
                void tickets.set(ticket.playerId, {
                    ...ticket,
                    version: (tickets.get(ticket.playerId)?.version ?? 0) + 1,
                })
            ),
        removeTicket: (id) => Promise.resolve(void tickets.delete(id)),
        enqueue: (key, waiting) =>
            Promise.resolve(
                void buckets.set(
                    key,
                    [...bucket(key).filter((w) => w.playerId !== waiting.playerId), waiting].sort(
                        (a, b) => a.joinedAt - b.joinedAt
                    )
                )
            ),
        dequeue: (key, id) =>
            Promise.resolve(
                void buckets.set(
                    key,
                    bucket(key).filter((w) => w.playerId !== id)
                )
            ),
        size: (key) => Promise.resolve(bucket(key).length),
        claim(key, count, { now, window, pairCapPerHour }) {
            const reach = (w: Rated) =>
                window.points + (window.growthPerSecond * Math.max(0, now - w.joinedAt)) / 1000;
            const recent = (a: Rated, b: Rated) =>
                (pairs.get(pairKey(a.playerId, b.playerId)) ?? []).filter(
                    (at) => at >= now - 3600000
                ).length;
            const fits = (a: Rated, b: Rated) =>
                Math.abs(a.rating - b.rating) <= Math.max(reach(a), reach(b)) &&
                recent(a, b) < pairCapPerHour;
            const taken = pickTable(bucket(key), count, fits);
            buckets.set(
                key,
                bucket(key).filter((w) => !taken.includes(w))
            );
            return Promise.resolve(taken.map(({ playerId, joinedAt }) => ({ playerId, joinedAt })));
        },
        recordPairs(ids, _matchId, at) {
            for (const [i, a] of ids.entries())
                for (const b of ids.slice(i + 1))
                    pairs.set(pairKey(a, b), [...(pairs.get(pairKey(a, b)) ?? []), at]);
            return Promise.resolve();
        },
    };
}
