import express from "express";
import request from "supertest";
import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { loggableError } from "@/lib/loggable-error";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { errorHandler } from "@/middleware/error-handler";
import { requestLogger } from "@/middleware/request-logger";
import { buildTestApp, baseEnvVars, TEST_ORIGIN } from "../helpers";
import type { PlayerService } from "@/modules/players/service/players";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const withJsonRoutes = () =>
    buildTestApp({
        players: {
            lookupPlayer: () => Promise.resolve(null),
            players: {} as PlayerService,
        },
    });

describe("origin check", () => {
    test("cross-site writes are refused whatever the path's letter case", async () => {
        for (const path of ["/api/v1/rooms", "/API/V1/rooms", "/Api/v1/Rooms"]) {
            const res = await request(buildTestApp())
                .post(path)
                .set("Origin", "https://evil.example")
                .send({})
                .expect(403);
            expect(res.body.error.code).toBe("FORBIDDEN");
        }
        await request(buildTestApp()).post("/API/V1/rooms").set("Origin", TEST_ORIGIN).expect(404);
    });
});
describe("Expo authorization proxy", () => {
    const appSeeing = (seen: string[]) =>
        buildTestApp({
            handleAuthRequest: (req) => {
                seen.push(req.url);
                return Promise.resolve(new Response(null, { status: 302 }));
            },
        });
    const proxy = "/api/v1/auth/expo-authorization-proxy";
    test("only redirects to Google's sign-in page", async () => {
        const seen: string[] = [];
        const app = appSeeing(seen);
        for (const target of [
            "https://evil.example/phish",
            "http://accounts.google.com/o/oauth2/v2/auth",
            "https://accounts.google.com.evil.example/",
            "https://accounts.google.com:8443/",
            "javascript:alert(1)",
        ]) {
            const res = await request(app)
                .get(proxy)
                .query({ authorizationURL: target })
                .expect(400);
            expect(res.body.error.code).toBe("VALIDATION_ERROR");
        }
        await request(app)
            .get(proxy.toUpperCase())
            .query({ authorizationURL: "https://x.example" })
            .expect(400);
        await request(app).get(proxy).expect(400);
        expect(seen).toEqual([]);
        await request(app)
            .get(proxy)
            .query({ authorizationURL: "https://accounts.google.com/o/oauth2/v2/auth?x=1" })
            .expect(302);
        expect(seen).toHaveLength(1);
    });
});
describe("request body errors", () => {
    test("an oversized body is 413 PAYLOAD_TOO_LARGE, not a 500", async () => {
        const res = await request(withJsonRoutes())
            .post("/api/v1/me/avatar")
            .set("Content-Type", "application/json")
            .send(JSON.stringify({ dataUrl: "x".repeat(600000) }))
            .expect(413);
        expect(res.body.error).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
    });
    test("an unsupported charset is 415 UNSUPPORTED_MEDIA_TYPE", async () => {
        const res = await request(withJsonRoutes())
            .post("/api/v1/me/avatar")
            .set("Content-Type", "application/json; charset=klingon")
            .send("{}")
            .expect(415);
        expect(res.body.error).toMatchObject({ code: "UNSUPPORTED_MEDIA_TYPE" });
    });
    test("an aborted or truncated body is a 400", async () => {
        const app = express();
        app.use(requestLogger(logger));
        app.post("/", () => {
            throw Object.assign(new Error("request aborted"), {
                status: 400,
                type: "request.aborted",
            });
        });
        app.use(errorHandler);
        const res = await request(app).post("/").expect(400);
        expect(res.body.error).toMatchObject({ code: "VALIDATION_ERROR" });
    });
});
describe("error logging", () => {
    test("database errors log only their code, constraint, and table", () => {
        const pgError = Object.assign(new Error("duplicate key value violates unique constraint"), {
            code: "23505",
            constraint: "users_email_unique",
            table: "users",
            detail: "Key (email)=(felix@example.test) already exists.",
        });
        const wrapped = new DrizzleQueryError(
            "insert into users (email) values ($1)",
            ["felix@example.test"],
            pgError
        );
        for (const error of [pgError, wrapped]) {
            const logged = loggableError(error);
            expect(logged).toEqual({
                type: "DatabaseError",
                code: "23505",
                constraint: "users_email_unique",
                table: "users",
            });
            expect(JSON.stringify(logged)).not.toContain("felix");
        }
        const plain = new Error("boom");
        expect(loggableError(plain)).toBe(plain);
    });
});
