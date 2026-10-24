import request from "supertest";
import { createApp } from "@/app";
import { sql } from "drizzle-orm";
import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { noAuth, testDatabases } from "../helpers";
import { createRedisFanout } from "@/realtime/fanout";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createRedis, type RedisHandle } from "@/redis/client";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const logger = createLogger(env);

let databases: ReturnType<typeof testDatabases>;

let redis: RedisHandle;

beforeAll(() => {
    databases = testDatabases(env);
    redis = createRedis(env, logger);
});
afterAll(async () => {
    redis.close();
    await databases.close();
});
describe("PostgreSQL", () => {
    test("both runtime pools answer a ping", async () => {
        await databases.app.ping();
        await databases.auth.ping();
        const result = await databases.app.db.execute<{
            server_version: string;
        }>(sql`show server_version`);
        expect(result.rows[0]?.server_version).toBeDefined();
    });
    test("applies committed migrations idempotently", async () => {
        const config = {
            migrationsFolder: "./src/db/migrations",
            migrationsSchema: "drizzle",
            migrationsTable: "__drizzle_migrations",
        };
        await migrate(databases.owner.db, config);
        await migrate(databases.owner.db, config);
        const result = await databases.owner.db.execute<{
            exists: boolean;
        }>(sql`select to_regclass('drizzle.__drizzle_migrations') is not null as exists`);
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
    test("reports every live dependency as ok, the gateway through its pub/sub ping", async () => {
        const pubsub = createRedis(env, logger);
        const fanout = createRedisFanout({
            publisher: redis.client,
            subscriber: pubsub.client,
            logger,
            channel: `it:health:${crypto.randomUUID()}`,
        });
        await fanout.subscribe(() => undefined);
        const app = createApp({
            ...noAuth,
            env,
            logger,
            checkDatabase: () => databases.app.ping(),
            checkRedis: () => redis.ping(),
            checkGateway: () => fanout.ping(),
        });
        const res = await request(app).get("/health").expect(200);
        expect(res.body).toEqual({ status: "ok", database: "ok", redis: "ok", gateway: "ok" });
        await fanout.close();
        pubsub.close();
    });
    test("reports Redis as down when it is unreachable", async () => {
        const unreachable = createRedis({ REDIS_URL: "redis://127.0.0.1:1" }, logger);
        const app = createApp({
            ...noAuth,
            env,
            logger,
            checkDatabase: () => databases.app.ping(),
            checkRedis: () => unreachable.ping(500),
            checkGateway: () => Promise.resolve(),
        });
        const res = await request(app).get("/health").expect(503);
        expect(res.body).toEqual({
            status: "degraded",
            database: "ok",
            redis: "error",
            gateway: "ok",
        });
        unreachable.close();
    });
});
