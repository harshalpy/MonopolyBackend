import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import type { RedisClient } from "bun";
import type { Logger } from "@/lib/logger";
import type { Database } from "@/db/client";
import { platformConfig } from "@/db/schema";
import { withTimeout } from "@/lib/with-timeout";
import { withAdmin, withSystem } from "@/db/context";

export interface ConfigRepository {
    loadGlobal: () => Promise<Map<string, unknown>>;
}

interface ConfigRow {
    key: string;
    value: unknown;
    version: number;
    updatedBy: string;
    updatedAt: Date;
}

interface ConfigWrite {
    key: string;
    value: unknown;
    description: string;
    updatedBy: string;
}

export interface ConfigSubscription {
    close: () => void;
}

export interface SharedConfigRepository extends ConfigRepository {
    writeGlobal: (write: ConfigWrite) => Promise<ConfigRow>;
    publish: () => Promise<void>;
    subscribe: (onReload: () => void) => Promise<ConfigSubscription>;
}

interface Deps {
    db: Database;
    redis: RedisClient;
    logger: Logger;
    keys?: {
        snapshot: string;
        channel: string;
    };
}

const SNAPSHOT_TTL_SECONDS = 600;

const DEFAULT_KEYS = { snapshot: "config:snapshot", channel: "config:reload" };

const snapshotSchema = z.object({ rows: z.record(z.string(), z.unknown()) });

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : "unknown error");

const rowColumns = {
    key: platformConfig.key,
    value: platformConfig.value,
    version: platformConfig.version,
    updatedBy: platformConfig.updatedBy,
    updatedAt: platformConfig.updatedAt,
};

export function createConfigRepository({
    db,
    redis,
    logger,
    keys = DEFAULT_KEYS,
}: Deps): SharedConfigRepository {
    const ready = async () => {
        if (redis.connected) return;
        await withTimeout(redis.connect(), 2000, "Redis connect");
    };

    async function loadFromDatabase() {
        const rows = await withTimeout(
            withSystem(db, "config.load", (tx) =>
                tx
                    .select({ key: platformConfig.key, value: platformConfig.value })
                    .from(platformConfig)
                    .where(eq(platformConfig.scope, "global"))
            ),
            2000,
            "Config load"
        );
        return new Map(rows.map((row) => [row.key, row.value]));
    }

    async function readSnapshot() {
        await ready();
        const raw = await withTimeout(redis.get(keys.snapshot), 1000, "Config snapshot read");
        if (raw === null) return null;
        const parsed = snapshotSchema.safeParse(JSON.parse(raw));
        return parsed.success ? new Map(Object.entries(parsed.data.rows)) : null;
    }

    async function writeSnapshot(rows: Map<string, unknown>) {
        await ready();
        const body = JSON.stringify({ rows: Object.fromEntries(rows) });
        await withTimeout(
            redis.send("SET", [keys.snapshot, body, "EX", String(SNAPSHOT_TTL_SECONDS)]),
            1000,
            "Config snapshot write"
        );
    }

    return {
        async loadGlobal() {
            const cached = await readSnapshot().catch((error: unknown) => {
                logger.warn(
                    { err: { message: errorMessage(error) } },
                    "Config snapshot unreadable"
                );
                return null;
            });
            if (cached) return cached;
            const rows = await loadFromDatabase();
            await writeSnapshot(rows).catch((error: unknown) => {
                logger.warn({ err: { message: errorMessage(error) } }, "Config snapshot not saved");
            });
            return rows;
        },
        async writeGlobal({ key, value, description, updatedBy }) {
            const [row] = await withTimeout(
                withAdmin(db, updatedBy, (tx) =>
                    tx
                        .insert(platformConfig)
                        .values({ key, scope: "global", value, description, updatedBy })
                        .onConflictDoUpdate({
                            target: [platformConfig.key, platformConfig.scope],
                            set: {
                                value,
                                description,
                                updatedBy,
                                version: sql`${platformConfig.version} + 1`,
                                updatedAt: sql`now()`,
                            },
                        })
                        .returning(rowColumns)
                ),
                2000,
                "Config write"
            );
            if (!row) throw new Error("Config write returned no row");
            return row;
        },
        async publish() {
            await writeSnapshot(await loadFromDatabase());
            await withTimeout(redis.publish(keys.channel, "reload"), 1000, "Config reload publish");
        },
        async subscribe(onReload) {
            await ready();
            const subscriber = await redis.duplicate();
            await subscriber.subscribe(keys.channel, () => {
                onReload();
            });
            return {
                close: () => {
                    subscriber.close();
                },
            };
        },
    };
}
