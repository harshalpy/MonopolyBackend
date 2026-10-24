import request from "supertest";
import { createApp } from "@/app";
import { testDatabases } from "../helpers";
import { createLogger } from "@/lib/logger";
import { createRedis } from "@/redis/client";
import { loadEnv, type Env } from "@/config/env";
import { createAuth } from "@/modules/auth/auth";
import { afterAll, describe, expect, test } from "bun:test";
import { createConfigService } from "@/modules/config/service/config";

const base = loadEnv({ ...process.env, LOG_LEVEL: "silent", TURNSTILE_SECRET_KEY: "" });

const env: Env = { ...base, NODE_ENV: "production", TRUST_PROXY_HOPS: 1 };

const logger = createLogger(env);

const databases = testDatabases(env);

const redis = createRedis(env, logger);

const origin = env.CORS_ORIGINS[0] ?? "http://localhost:8000";

const byte = () => Math.floor(Math.random() * 250) + 1;

const [realA, realB] = [`10.${byte()}.${byte()}.1`, `10.${byte()}.${byte()}.2`];

const config = createConfigService({
    repository: { loadGlobal: () => Promise.resolve(new Map()) },
    logger,
});

const mailer = { send: () => Promise.resolve(), close: () => undefined };

const auth = createAuth({
    env,
    db: databases.auth.db,
    redis: redis.client,
    mailer,
    logger,
    config,
});

const app = createApp({
    env,
    logger,
    checkDatabase: () => databases.auth.ping(),
    checkRedis: () => redis.ping(),
    handleAuthRequest: auth.handler,
    socialProviders: [],
});

const signIn = (forwardedFor: string) =>
    request(app)
        .post("/api/v1/auth/sign-in/email")
        .set("Origin", origin)
        .set("X-Forwarded-For", forwardedFor)
        .send({});

afterAll(async () => {
    for (const ip of [realA, realB]) {
        const keys = (await redis.client.send("KEYS", [`auth:rate-limit:${ip}*`])) as string[];
        if (keys.length > 0) await redis.client.del(...keys);
    }
    redis.close();
    await databases.close();
});
describe("Better Auth rate limits key on the trusted client IP (production)", () => {
    test("a spoofed X-Forwarded-For prefix doesn't buy a fresh bucket", async () => {
        const { max } = (await config.get("auth.rateLimit")).signIn;
        const statuses: number[] = [];
        for (let attempt = 0; attempt <= max; attempt++) {
            const res = await signIn(`198.51.100.${attempt + 1}, ${realA}`);
            statuses.push(res.status);
        }
        expect(statuses.slice(0, max)).toEqual(Array.from({ length: max }, () => 400));
        expect(statuses.at(-1)).toBe(429);
    });
    test("a different real client IP has its own bucket", async () => {
        const res = await signIn(realB);
        expect(res.status).toBe(400);
    });
});
