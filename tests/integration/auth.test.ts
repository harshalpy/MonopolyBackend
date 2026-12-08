import request from "supertest";
import { eq } from "drizzle-orm";
import { createApp } from "@/app";
import { users } from "@/db/schema";
import { loadEnv } from "@/config/env";
import { createHash } from "node:crypto";
import { testDatabases } from "../helpers";
import { createLogger } from "@/lib/logger";
import { createAuth } from "@/modules/auth/auth";
import type { Email } from "@/modules/auth/mailer";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createRedis, type RedisHandle } from "@/redis/client";
import { createConfigService } from "@/modules/config/service/config";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

const env = loadEnv({
    ...process.env,
    LOG_LEVEL: "silent",
    TURNSTILE_SECRET_KEY: "",
    TRUST_PROXY_HOPS: "1",
});

const logger = createLogger(env);

const origin = env.CORS_ORIGINS[0] ?? "http://localhost:8000";

const byte = () => Math.floor(Math.random() * 250) + 1;

const clientIp = `10.${byte()}.${byte()}.${byte()}`;

const email = `it-${crypto.randomUUID()}@example.test`;

const password = "integration-only-password-1";

const inbox: Email[] = [];

let sessionCookie = "";

const endedSessions: string[] = [];

let databases: ReturnType<typeof testDatabases>;

let redis: RedisHandle;

let app: ReturnType<typeof createApp>;

const post = (path: string, body: object) =>
    request(app)
        .post(`/api/v1/auth${path}`)
        .set("Origin", origin)
        .set("X-Forwarded-For", clientIp)
        .send(body);

async function nextEmail(): Promise<Email> {
    for (let attempt = 0; attempt < 50; attempt++) {
        const email = inbox.shift();
        if (email) return email;
        await Bun.sleep(20);
    }
    throw new Error("no email was sent");
}

beforeAll(async () => {
    databases = testDatabases(env);
    redis = createRedis(env, logger);
    await migrate(databases.owner.db, {
        migrationsFolder: "./src/db/migrations",
        migrationsSchema: "drizzle",
        migrationsTable: "__drizzle_migrations",
    });
    const mailer = {
        send: (sent: Email) => Promise.resolve(void inbox.push(sent)),
        close: () => undefined,
    };
    const config = createConfigService({
        repository: {
            loadGlobal: () => Promise.resolve(new Map([["auth.resetsPerEmailPerHour", 2]])),
        },
        logger,
    });
    const auth = createAuth({
        env,
        db: databases.auth.db,
        redis: redis.client,
        mailer,
        logger,
        config,
        onSessionEnded: (userId) => void endedSessions.push(userId),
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
    await databases.owner.db.delete(users).where(eq(users.email, email));
    await redis.client.del(`auth:reset:${createHash("sha256").update(email).digest("hex")}`);
    const keys = (await redis.client.send("KEYS", [`auth:rate-limit:${clientIp}*`])) as string[];
    if (keys.length > 0) await redis.client.del(...keys);
    redis.close();
    await databases.close();
});
describe("email and password accounts", () => {
    test("sign up signs the player straight in and emails a link to verify the address", async () => {
        const signUp = await post("/sign-up/email", {
            name: "Felix",
            email,
            password,
            newsletterConsent: true,
            image: "https://tracker.example/pixel.png",
        }).expect(200);
        expect(signUp.body.user).toMatchObject({
            email,
            emailVerified: false,
            image: null,
            newsletterConsent: true,
        });
        const cookies = signUp.headers["set-cookie"] as unknown as string[];
        expect(cookies.join(";")).toContain("deal-empire.session_token=");
        sessionCookie = cookies.map((cookie) => cookie.split(";")[0]).join("; ");
        const session = await request(app)
            .get("/api/v1/auth/get-session")
            .set("Cookie", sessionCookie)
            .expect(200);
        expect(session.body.user).toMatchObject({ email, name: "Felix", emailVerified: false });
        const verify = await nextEmail();
        expect(verify).toMatchObject({ to: email, subject: "Confirm your Deal Empire email" });
        const link = new URL(/https?:\/\/\S+/.exec(verify.text)?.[0] ?? "");
        expect(link.pathname).toBe("/auth/verify-email");
        // Frontend rewrites /auth/verify-email → /api/v1/auth/verify-email; hit the API path here.
        await request(app).get(`/api/v1/auth/verify-email${link.search}`).expect(302);
        const [stored] = await databases.owner.db
            .select({ verified: users.emailVerified })
            .from(users)
            .where(eq(users.email, email));
        expect(stored?.verified).toBe(true);
    });
    test("a profile photo can only be cleared or set to the player's own upload", async () => {
        const update = (image: unknown) =>
            post("/update-user", { image }).set("Cookie", sessionCookie);
        const [me] = await databases.owner.db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.email, email));
        const id = me?.id ?? "";
        const someoneElse = crypto.randomUUID();
        for (const hostile of [
            "https://tracker.example/pixel.png",
            "javascript:alert(1)",
            "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
            `/api/v1/avatars/${someoneElse}.webp?v=0123456789`,
            `/api/v1/avatars/${id}.webp?v=0123456789&x=1`,
            `/api/v1/avatars/${id}.svg?v=0123456789`,
            "https://lh3.googleusercontent.com/a/photo",
            42,
        ]) {
            const refused = await update(hostile).expect(400);
            expect(refused.body.code).toBe("INVALID_IMAGE");
        }
        await update(`/api/v1/avatars/${id}.webp?v=0123456789`).expect(200);
        await update(null).expect(200);
        const [stored] = await databases.owner.db
            .select({ image: users.image })
            .from(users)
            .where(eq(users.email, email));
        expect(stored?.image).toBeNull();
    });
    test("signing out reports the ended session so the player's sockets close", async () => {
        const [me] = await databases.owner.db
            .select({ id: users.id })
            .from(users)
            .where(eq(users.email, email));
        await post("/sign-out", {}).set("Cookie", sessionCookie).expect(200);
        await Bun.sleep(50);
        expect(endedSessions).toEqual([me?.id ?? "missing"]);
    });
    test("signs in again with the same email and password", async () => {
        const res = await post("/sign-in/email", { email, password }).expect(200);
        expect(res.body.user.email).toBe(email);
    });
    test("lets the player change their display name, within limits", async () => {
        const signIn = await post("/sign-in/email", { email, password }).expect(200);
        const cookie = (signIn.headers["set-cookie"] as unknown as string[])
            .map((value) => value.split(";")[0])
            .join("; ");
        const update = (name: string) => post("/update-user", { name }).set("Cookie", cookie);
        const updated = await update("  Felix   the Fox ").expect(200);
        const refreshed = new Map(cookie.split("; ").map((c) => [c.split("=")[0], c]));
        for (const value of (updated.headers["set-cookie"] as unknown as string[] | undefined) ??
            [])
            refreshed.set(value.split("=")[0], value.split(";")[0] ?? "");
        const session = await request(app)
            .get("/api/v1/auth/get-session")
            .set("Cookie", [...refreshed.values()].join("; "))
            .expect(200);
        expect(session.body.user.name).toBe("Felix the Fox");
        const blank = await update("   ").expect(400);
        expect(blank.body.code).toBe("INVALID_DISPLAY_NAME");
        await update("x".repeat(33)).expect(400);
    });
    test("refuses a second account with the same email", async () => {
        const res = await post("/sign-up/email", { name: "Copy", email, password }).expect(422);
        expect(res.body.code).toBe("USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL");
    });
    test("emails a password reset link, up to auth.resetsPerEmailPerHour per address", async () => {
        const requestReset = () =>
            post("/request-password-reset", { email, redirectTo: "/reset-password" }).expect(200);
        await requestReset();
        const reset = await nextEmail();
        expect(reset.to).toBe(email);
        expect(reset.text).toContain("/auth/reset-password/");
        expect(reset.text).not.toContain("/api/v1/auth/reset-password/");
        await requestReset();
        await nextEmail();
        await requestReset();
        await Bun.sleep(100);
        expect(inbox).toHaveLength(0);
    });
    test("rejects a wrong password without saying whether the email exists", async () => {
        const res = await post("/sign-in/email", { email, password: "wrong-password-123" });
        expect([401, 429]).toContain(res.status);
        if (res.status === 401) expect(res.body.code).toBe("INVALID_EMAIL_OR_PASSWORD");
    });
    test("rate-limits repeated sign-in attempts from one IP", async () => {
        const statuses: number[] = [];
        for (let attempt = 0; attempt < 6; attempt++) {
            const res = await post("/sign-in/email", { email, password: "wrong-password-123" });
            statuses.push(res.status);
        }
        expect(statuses).toContain(429);
    });
});
