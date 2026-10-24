import { and, eq } from "drizzle-orm";
import { loadEnv } from "@/config/env";
import { testDatabases } from "../helpers";
import { createLogger } from "@/lib/logger";
import { platformConfig } from "@/db/schema";
import { createRedis } from "@/redis/client";
import { afterAll, describe, expect, test } from "bun:test";
import { createRateLimitStore } from "@/redis/rate-limit-store";
import { createConfigService } from "@/modules/config/service/config";
import { createConfigRepository } from "@/modules/config/repository/config";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const logger = createLogger(env);

const databases = testDatabases(env);

const owner = databases.owner.db;

const redis = createRedis(env, logger);

const suffix = crypto.randomUUID();

const keys = { snapshot: `it:config:snapshot:${suffix}`, channel: `it:config:reload:${suffix}` };

const KEY = "matches.pageSize";

const rateKey = `it-${suffix}`;

const global = and(eq(platformConfig.key, KEY), eq(platformConfig.scope, "global"));

const original = await owner.select().from(platformConfig).where(global);

afterAll(async () => {
    const [row] = original;
    if (row) await owner.update(platformConfig).set(row).where(global);
    else await owner.delete(platformConfig).where(global);
    await redis.client.del(keys.snapshot, `rate:http:${rateKey}`);
    redis.close();
    await databases.close();
});
describe("shared platform_config", () => {
    test("a config write updates PostgreSQL, the Redis snapshot, and every subscribed instance", async () => {
        const repository = createConfigRepository({
            db: databases.app.db,
            redis: redis.client,
            logger,
            keys,
        });
        const config = createConfigService({ repository, logger });
        const other = createConfigService({ repository, logger });
        let reloads = 0;
        const subscription = await repository.subscribe(() => {
            reloads += 1;
            other.invalidate();
        });
        try {
            await other.get(KEY);
            expect(await redis.client.get(keys.snapshot)).not.toBeNull();
            const written = await repository.writeGlobal({
                key: KEY,
                value: { default: 7, max: 9 },
                description: "integration test",
                updatedBy: "it",
            });
            await repository.publish();
            config.invalidate();
            expect(written).toMatchObject({
                value: { default: 7, max: 9 },
                updatedBy: "it",
            });
            expect(written.version).toBe((original[0]?.version ?? 0) + 1);
            const snapshot = JSON.parse((await redis.client.get(keys.snapshot)) ?? "{}");
            expect(snapshot.rows[KEY]).toEqual({ default: 7, max: 9 });
            for (let i = 0; i < 50 && reloads === 0; i++) await Bun.sleep(20);
            expect(reloads).toBeGreaterThan(0);
            expect(await other.get(KEY)).toEqual({ default: 7, max: 9 });
            expect(await config.get(KEY)).toEqual({ default: 7, max: 9 });
            const [row] = await owner.select().from(platformConfig).where(global);
            expect(row).toMatchObject({ value: { default: 7, max: 9 }, updatedBy: "it" });
        } finally {
            subscription.close();
        }
    });
    test("reads fall back to PostgreSQL and refill the snapshot when it's missing", async () => {
        const repository = createConfigRepository({
            db: databases.app.db,
            redis: redis.client,
            logger,
            keys,
        });
        await redis.client.del(keys.snapshot);
        const rows = await repository.loadGlobal();
        expect(rows.get(KEY)).toEqual({ default: 7, max: 9 });
        expect(await redis.client.get(keys.snapshot)).not.toBeNull();
    });
});
describe("HTTP rate limit store", () => {
    test("counts hits in a fixed window that expires", async () => {
        const store = createRateLimitStore(redis.client);
        const first = await store.hit(rateKey, 2000);
        const second = await store.hit(rateKey, 2000);
        expect(first.count).toBe(1);
        expect(second.count).toBe(2);
        expect(second.resetMs).toBeGreaterThan(0);
        expect(second.resetMs).toBeLessThanOrEqual(2000);
        await Bun.sleep(2100);
        expect((await store.hit(rateKey, 2000)).count).toBe(1);
    });
});
