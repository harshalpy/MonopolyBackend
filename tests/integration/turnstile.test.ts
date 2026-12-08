import request from "supertest";
import { createApp } from "@/app";
import { users } from "@/db/schema";
import { inArray } from "drizzle-orm";
import { loadEnv } from "@/config/env";
import { testDatabases } from "../helpers";
import { createLogger } from "@/lib/logger";
import { createAuth } from "@/modules/auth/auth";
import { createRedis, type RedisHandle } from "@/redis/client";
import { createConfigService } from "@/modules/config/service/config";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const env = loadEnv({
    ...process.env,
    LOG_LEVEL: "silent",
    TURNSTILE_SECRET_KEY: "test-secret",
    TRUST_PROXY_HOPS: "1",
});

const logger = createLogger(env);

const origin = env.CORS_ORIGINS[0] ?? "http://localhost:8000";

const byte = () => Math.floor(Math.random() * 250) + 1;

const clientIp = `10.${byte()}.${byte()}.${byte()}`;

const emails: string[] = [];

const password = "integration-only-password-1";

let databases: ReturnType<typeof testDatabases>;

let redis: RedisHandle;

let app: ReturnType<typeof createApp>;

const siteverify = Bun.serve({
    port: 0,
    async fetch(req) {
        const body = (await req.json()) as {
            secret: string;
            response: string;
        };
        const success = body.secret === "test-secret" && body.response === "good-token";
        return Response.json({ success, "error-codes": success ? [] : ["invalid-input-response"] });
    },
});

const signUp = (token?: string) => {
    const email = `turnstile-${crypto.randomUUID()}@example.test`;
    emails.push(email);
    const req = request(app)
        .post("/api/v1/auth/sign-up/email")
        .set("Origin", origin)
        .set("X-Forwarded-For", clientIp);
    if (token) void req.set("x-captcha-response", token);
    return { email, res: req.send({ name: "Felix", email, password }) };
};

beforeAll(() => {
    databases = testDatabases(env);
    redis = createRedis(env, logger);
    const mailer = { send: () => Promise.resolve(), close: () => undefined };
    const auth = createAuth({
        env,
        db: databases.auth.db,
        redis: redis.client,
        mailer,
        logger,
        config: createConfigService({
            repository: { loadGlobal: () => Promise.resolve(new Map()) },
            logger,
        }),
        turnstileVerifyUrl: `http://127.0.0.1:${siteverify.port}/siteverify`,
    });
    app = createApp({
        env,
        logger,
        checkDatabase: () => databases.auth.ping(),
        checkRedis: () => redis.ping(),
        handleAuthRequest: auth.handler,
        socialProviders: [],
    });
});
afterAll(async () => {
    await databases.owner.db.delete(users).where(inArray(users.email, emails));
    const keys = (await redis.client.send("KEYS", [`auth:rate-limit:${clientIp}*`])) as string[];
    if (keys.length > 0) await redis.client.del(...keys);
    void siteverify.stop(true);
    redis.close();
    await databases.close();
});
describe("Cloudflare Turnstile on sign-up, log-in, and password resets", () => {
    test("sign-up without a Turnstile token is refused", async () => {
        const { res } = signUp();
        const refused = await res.expect(400);
        expect(refused.body.code).toBe("MISSING_RESPONSE");
    });
    test("sign-up with a token Cloudflare rejects is refused", async () => {
        const { res } = signUp("bad-token");
        await res.expect(403);
    });
    test("sign-up and log-in go through with a valid token", async () => {
        const { email, res } = signUp("good-token");
        await res.expect(200);
        const login = request(app)
            .post("/api/v1/auth/sign-in/email")
            .set("Origin", origin)
            .set("X-Forwarded-For", clientIp);
        await login.send({ email, password }).expect(400);
        await request(app)
            .post("/api/v1/auth/sign-in/email")
            .set("Origin", origin)
            .set("X-Forwarded-For", clientIp)
            .set("x-captcha-response", "good-token")
            .send({ email, password })
            .expect(200);
    });
    test("a password reset request needs a valid token too", async () => {
        const reset = (token?: string) => {
            const req = request(app)
                .post("/api/v1/auth/request-password-reset")
                .set("Origin", origin)
                .set("X-Forwarded-For", clientIp);
            if (token) void req.set("x-captcha-response", token);
            return req.send({ email: "nobody@example.test", redirectTo: "/reset-password" });
        };
        const missing = await reset().expect(400);
        expect(missing.body.code).toBe("MISSING_RESPONSE");
        await reset("good-token").expect(200);
    });
});
