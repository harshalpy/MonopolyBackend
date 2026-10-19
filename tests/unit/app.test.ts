import request from "supertest";
import { describe, expect, test } from "bun:test";

import { buildTestApp, failing, TEST_ORIGIN } from "../helpers";

describe("GET /health", () => {
    test("returns 200 when PostgreSQL and Redis are healthy", async () => {
        const res = await request(buildTestApp()).get("/health").expect(200);

        expect(res.body).toEqual({ status: "ok", database: "ok", redis: "ok" });
        expect(res.headers["cache-control"]).toBe("no-store");
    });

    test.each([
        ["database", { checkDatabase: failing("connect ECONNREFUSED 127.0.0.1:5432") }],
        ["redis", { checkRedis: failing("Redis ping timed out after 2000ms") }],
    ] as const)("returns 503 when %s is down", async (name, overrides) => {
        const res = await request(buildTestApp(overrides)).get("/health").expect(503);

        expect(res.body.status).toBe("degraded");
        expect(res.body[name]).toBe("error");
    });

    test("reports each dependency independently", async () => {
        const app = buildTestApp({ checkDatabase: failing("down"), checkRedis: failing("down") });
        const res = await request(app).get("/health").expect(503);

        expect(res.body).toEqual({ status: "degraded", database: "error", redis: "error" });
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
});
