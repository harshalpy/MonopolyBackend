import request from "supertest";
import { createApp } from "@/app";
import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { noAuth, failing, baseEnvVars, buildTestApp, TEST_ORIGIN } from "../helpers";

describe("GET /livez", () => {
    test("is a cheap process liveness check", async () => {
        const res = await request(buildTestApp()).get("/livez").expect(200);
        expect(res.body).toEqual({ status: "ok" });
        expect(res.headers["cache-control"]).toBe("no-store");
    });
});

describe("GET /health", () => {
    test("returns 200 when PostgreSQL, Redis, and the gateway are healthy", async () => {
        const res = await request(buildTestApp()).get("/health").expect(200);
        expect(res.body).toEqual({ status: "ok", database: "ok", redis: "ok", gateway: "ok" });
        expect(res.headers["cache-control"]).toBe("no-store");
    });
    test.each([
        ["database", { checkDatabase: failing("connect ECONNREFUSED 127.0.0.1:5432") }],
        ["redis", { checkRedis: failing("Redis ping timed out after 2000ms") }],
        ["gateway", { checkGateway: failing("Gateway pub/sub ping timed out") }],
    ] as const)("returns 503 when %s is down", async (name, overrides) => {
        const res = await request(buildTestApp(overrides)).get("/health").expect(503);
        expect(res.body.status).toBe("degraded");
        expect(res.body[name]).toBe("error");
    });
    test("reports each dependency independently", async () => {
        const app = buildTestApp({ checkDatabase: failing("down"), checkRedis: failing("down") });
        const res = await request(app).get("/health").expect(503);
        expect(res.body).toEqual({
            status: "degraded",
            database: "error",
            redis: "error",
            gateway: "ok",
        });
    });
    test("reports the gateway as down when the app was built without one", async () => {
        const env = loadEnv({ ...baseEnvVars });
        const app = createApp({
            ...noAuth,
            env,
            logger: createLogger(env),
            checkDatabase: () => Promise.resolve(),
            checkRedis: () => Promise.resolve(),
        });
        const res = await request(app).get("/health").expect(503);
        expect(res.body.gateway).toBe("error");
    });
    test("never leaks failure details", async () => {
        const app = buildTestApp({ checkDatabase: failing("password authentication failed") });
        const res = await request(app).get("/health").expect(503);
        expect(JSON.stringify(res.body)).not.toContain("password");
    });
    test("returns 503 while shutting down", async () => {
        const res = await request(buildTestApp({ isShuttingDown: () => true }))
            .get("/health")
            .expect(503);
        expect(res.body.status).toBe("shutting_down");
    });
});
describe("request IDs", () => {
    test("generates an X-Request-Id when none is supplied", async () => {
        const res = await request(buildTestApp()).get("/health");
        expect(res.headers["x-request-id"]).toMatch(/^[0-9a-f-]{36}$/);
    });
    test("reuses a safe incoming X-Request-Id", async () => {
        const res = await request(buildTestApp())
            .get("/health")
            .set("X-Request-Id", "trace-12345678");
        expect(res.headers["x-request-id"]).toBe("trace-12345678");
    });
    test("replaces an unsafe incoming X-Request-Id", async () => {
        const res = await request(buildTestApp())
            .get("/health")
            .set("X-Request-Id", "bad id with spaces\tand tabs");
        expect(res.headers["x-request-id"]).not.toContain(" ");
    });
});
describe("errors and security", () => {
    test("unknown routes return the standard 404 error body", async () => {
        const res = await request(buildTestApp()).get("/nope?token=abc").expect(404);
        expect(res.body.error).toEqual({
            code: "NOT_FOUND",
            message: "Route GET /nope not found",
            requestId: res.headers["x-request-id"],
        });
    });
    test("sets Helmet headers and hides X-Powered-By", async () => {
        const res = await request(buildTestApp()).get("/health");
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["x-powered-by"]).toBeUndefined();
    });
    test("allows CORS only for allowlisted origins", async () => {
        const app = buildTestApp();
        const allowed = await request(app).get("/health").set("Origin", TEST_ORIGIN);
        expect(allowed.headers["access-control-allow-origin"]).toBe(TEST_ORIGIN);
        const denied = await request(app).get("/health").set("Origin", "https://evil.example");
        expect(denied.headers["access-control-allow-origin"]).toBeUndefined();
    });
    test("lets allowlisted origins send their session cookie on writes", async () => {
        const preflight = await request(buildTestApp())
            .options("/api/v1/rooms")
            .set("Origin", TEST_ORIGIN)
            .set("Access-Control-Request-Method", "POST")
            .set("Access-Control-Request-Headers", "content-type");
        expect(preflight.headers["access-control-allow-origin"]).toBe(TEST_ORIGIN);
        expect(preflight.headers["access-control-allow-credentials"]).toBe("true");
        expect(preflight.headers["access-control-allow-methods"]).toContain("POST");
    });
    test("refuses API writes from other sites but allows the native app and reads", async () => {
        const seen: string[] = [];
        const app = buildTestApp({
            handleAuthRequest: (req) => {
                seen.push(req.method);
                return Promise.resolve(Response.json({ ok: true }));
            },
        });
        const path = "/api/v1/auth/sign-out";
        const evil = await request(app)
            .post(path)
            .set("Origin", "https://evil.example")
            .expect(403);
        expect(evil.body.error).toMatchObject({ code: "FORBIDDEN" });
        expect(typeof evil.body.error.requestId).toBe("string");
        await request(app).post(path).set("Sec-Fetch-Site", "cross-site").expect(403);
        await request(app).post(path).set("Origin", TEST_ORIGIN).expect(200);
        await request(app).post(path).set("Sec-Fetch-Site", "same-origin").expect(200);
        await request(app).post(path).expect(200);
        await request(app).get(path).set("Origin", "https://evil.example").expect(200);
        expect(seen).toEqual(["POST", "POST", "POST", "GET"]);
    });
});
