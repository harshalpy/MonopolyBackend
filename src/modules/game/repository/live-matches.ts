import { asc, eq } from "drizzle-orm";
import type { Database } from "@/db/client";
import { withTimeout } from "@/lib/with-timeout";
import { withSystem, type Tx } from "@/db/context";
import { liveMatches, liveMatchEvents } from "@/db/schema";
import type { LoggedEvent, MatchRecord } from "@/modules/game/game.types";
import type { MatchStateRepository } from "@/modules/game/repository/game";

const EVENT_BATCH = 500;

function withoutLog(record: MatchRecord): Omit<MatchRecord, "log"> {
    const { log: _log, ...rest } = record;
    return rest;
}

export interface LiveMatchArchive {
    create: (record: MatchRecord, batch: LoggedEvent[]) => Promise<void>;
    save: (record: MatchRecord, batch: LoggedEvent[]) => Promise<void>;
    load: (matchId: string) => Promise<{ record: MatchRecord; log: LoggedEvent[] } | null>;
    clear: (matchId: string) => Promise<void>;
}

export interface DurableMatchStateRepository extends MatchStateRepository {
    setOnHydrated: (handler: (record: MatchRecord) => Promise<void>) => void;
}

async function appendEvents(tx: Tx, matchId: string, start: number, batch: LoggedEvent[]) {
    if (batch.length === 0) return;
    const rows = batch.map(({ at, event }, i) => ({
        matchId,
        seq: start + i,
        type: event.type,
        payload: event,
        at: new Date(at),
    }));
    for (let offset = 0; offset < rows.length; offset += EVENT_BATCH) {
        await tx.insert(liveMatchEvents).values(rows.slice(offset, offset + EVENT_BATCH));
    }
}

export function createPostgresLiveMatchArchive(db: Database): LiveMatchArchive {
    return {
        async create(record, batch) {
            await withTimeout(
                withSystem(db, "liveMatches.persist", async (tx) => {
                    await tx.insert(liveMatches).values({
                        matchId: record.matchId,
                        roomCode: record.roomCode,
                        version: record.version,
                        eventCount: batch.length,
                        record: withoutLog(record),
                        updatedAt: new Date(),
                    });
                    await appendEvents(tx, record.matchId, 0, batch);
                }),
                5000,
                "Live match persist"
            );
        },
        async save(record, batch) {
            await withTimeout(
                withSystem(db, "liveMatches.persist", async (tx) => {
                    const current = await tx
                        .select({ eventCount: liveMatches.eventCount })
                        .from(liveMatches)
                        .where(eq(liveMatches.matchId, record.matchId))
                        .limit(1);
                    const start = current[0]?.eventCount ?? 0;
                    await tx
                        .insert(liveMatches)
                        .values({
                            matchId: record.matchId,
                            roomCode: record.roomCode,
                            version: record.version,
                            eventCount: start + batch.length,
                            record: withoutLog(record),
                            updatedAt: new Date(),
                        })
                        .onConflictDoUpdate({
                            target: liveMatches.matchId,
                            set: {
                                version: record.version,
                                eventCount: start + batch.length,
                                record: withoutLog(record),
                                updatedAt: new Date(),
                            },
                        });
                    await appendEvents(tx, record.matchId, start, batch);
                }),
                5000,
                "Live match persist"
            );
        },
        async load(matchId) {
            return withTimeout(
                withSystem(db, "liveMatches.load", async (tx) => {
                    const rows = await tx
                        .select()
                        .from(liveMatches)
                        .where(eq(liveMatches.matchId, matchId))
                        .limit(1);
                    const row = rows[0];
                    if (!row) return null;
                    const events = await tx
                        .select()
                        .from(liveMatchEvents)
                        .where(eq(liveMatchEvents.matchId, matchId))
                        .orderBy(asc(liveMatchEvents.seq));
                    const log: LoggedEvent[] = events.map((event) => ({
                        at: event.at.getTime(),
                        event: event.payload as LoggedEvent["event"],
                    }));
                    return { record: { ...row.record, version: row.version }, log };
                }),
                5000,
                "Live match load"
            );
        },
        async clear(matchId) {
            await withTimeout(
                withSystem(db, "liveMatches.clear", async (tx) => {
                    await tx.delete(liveMatches).where(eq(liveMatches.matchId, matchId));
                }),
                5000,
                "Live match clear"
            );
        },
    };
}

export function createMemoryLiveMatchArchive(): LiveMatchArchive {
    const records = new Map<string, MatchRecord>();
    const logs = new Map<string, LoggedEvent[]>();
    return {
        create(record, batch) {
            records.set(record.matchId, withoutLog(record));
            logs.set(record.matchId, [...batch]);
            return Promise.resolve();
        },
        save(record, batch) {
            records.set(record.matchId, withoutLog(record));
            const prior = logs.get(record.matchId) ?? [];
            logs.set(record.matchId, [...prior, ...batch]);
            return Promise.resolve();
        },
        load(matchId) {
            const record = records.get(matchId);
            if (!record) return Promise.resolve(null);
            return Promise.resolve({
                record: structuredClone(record),
                log: structuredClone(logs.get(matchId) ?? []),
            });
        },
        clear(matchId) {
            records.delete(matchId);
            logs.delete(matchId);
            return Promise.resolve();
        },
    };
}

export function createDurableMatchStateRepository(
    redis: MatchStateRepository,
    archive: LiveMatchArchive,
    options: {
        onHydrated?: (record: MatchRecord) => Promise<void>;
    } = {}
): DurableMatchStateRepository {
    let onHydrated = options.onHydrated;

    async function hydrate(matchId: string): Promise<MatchRecord | null> {
        const loaded = await archive.load(matchId);
        if (!loaded) return null;
        const { record, log } = loaded;
        const seeded = await redis.create(record, log);
        if (!seeded) {
            const raced = await redis.get(matchId);
            if (raced) return raced;
        }
        await onHydrated?.(record).catch(() => undefined);
        return (await redis.get(matchId)) ?? record;
    }

    return {
        setOnHydrated(handler) {
            onHydrated = handler;
        },
        async get(matchId) {
            const cached = await redis.get(matchId);
            if (cached) return cached;
            return hydrate(matchId);
        },
        async create(record, batch) {
            const ok = await redis.create(record, batch);
            if (ok) await archive.create(record, batch).catch(() => undefined);
            return ok;
        },
        async save(record, batch) {
            const ok = await redis.save(record, batch);
            if (ok) await archive.save(record, batch).catch(() => undefined);
            return ok;
        },
        async log(record) {
            try {
                return await redis.log(record);
            } catch {
                const loaded = await archive.load(record.matchId);
                return loaded?.log ?? record.log ?? [];
            }
        },
    };
}

export async function clearLiveMatch(archive: LiveMatchArchive, matchId: string) {
    await archive.clear(matchId);
}
