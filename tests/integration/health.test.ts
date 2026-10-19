import request from "supertest";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createApp } from "@/app";
import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { createRedis, type RedisHandle } from "@/redis/client";
import { createDatabase, type DatabaseHandle } from "@/db/client";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });
const logger = createLogger(env);
let database: DatabaseHandle;
let redis: RedisHandle;

beforeAll(() => {
    database = createDatabase(env, logger);
    redis = createRedis(env, logger);
});

afterAll(async () => {
    redis.close();
    await database.close();
});

describe("PostgreSQL", () => {
    test("answers a ping", async () => {
        await database.ping();
        const result = await database.db.execute<{ server_version: string }>(
            sql`show server_version`
        );
        expect(result.rows[0]?.server_version).toBeDefined();
    });

    test("applies committed migrations idempotently", async () => {
        const config = {
            migrationsFolder: "./src/db/migrations",
            migrationsSchema: "drizzle",
            migrationsTable: "__drizzle_migrations",
        };
        await migrate(database.db, config);
        await migrate(database.db, config);

        const result = await database.db.execute<{ exists: boolean }>(
            sql`select to_regclass('drizzle.__drizzle_migrations') is not null as exists`
        );
        expect(result.rows[0]?.exists).toBe(true);
    });
});

describe("Redis", () => {
    test("answers a ping", async () => {
        await redis.ping();
    });

    test("close() is idempotent and later pings fail", async () => {
        const handle = createRedis(env, logger);
        await handle.ping();
        handle.close();
        handle.close();
        const error = await handle.ping(500).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(Error);
    });
});

describe("GET /health", () => {
    test("reports both live dependencies as ok", async () => {
        const app = createApp({
            env,
            logger,
            checkDatabase: () => database.ping(),
            checkRedis: () => redis.ping(),
        });

        const res = await request(app).get("/health").expect(200);
        expect(res.body).toEqual({ status: "ok", database: "ok", redis: "ok" });
    });

    test("reports Redis as down when it is unreachable", async () => {
        const unreachable = createRedis({ REDIS_URL: "redis://127.0.0.1:1" }, logger);
        const app = createApp({
            env,
            logger,
            checkDatabase: () => database.ping(),
            checkRedis: () => unreachable.ping(500),
        });

        const res = await request(app).get("/health").expect(503);
        expect(res.body).toEqual({ status: "degraded", database: "ok", redis: "error" });
        unreachable.close();
    });
});
