import request from "supertest";
import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import type { Request } from "express";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { baseEnvVars, buildTestApp } from "../helpers";
import { routeKey } from "@/middleware/rate-limit-key";
import type { Player } from "@/modules/players/player";
import type { RateLimitStore } from "@/redis/rate-limit-store";
import { CONFIG_REGISTRY } from "@/modules/config/config.registry";
import { createConfigService } from "@/modules/config/service/config";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const felix: Player = { id: "u1", name: "Felix", image: null, emailVerified: true };

function memoryRateStore(): RateLimitStore & {
    keys: string[];
} {
    const counts = new Map<string, number>();
    const keys: string[] = [];
    return {
        keys,
        hit(key) {
            keys.push(key);
            counts.set(key, (counts.get(key) ?? 0) + 1);
            return Promise.resolve({ count: counts.get(key) ?? 1, resetMs: 42300 });
        },
    };
}

function appWith(opts: {
    store: RateLimitStore;
    player?: Player | null;
    rows?: Record<string, unknown>;
    trustProxyHops?: number;
}) {
    const env = loadEnv({ ...baseEnvVars, TRUST_PROXY_HOPS: String(opts.trustProxyHops ?? 0) });
    return buildTestApp({
        env,
        rateLimit: {
            store: opts.store,
            config: createConfigService({ repository: configRows(opts.rows ?? {}), logger }),
            lookupPlayer: () => Promise.resolve(opts.player ?? null),
            logger,
        },
    });
}

describe("HTTP rate limits", () => {
    test("signed-out requests count per IP and get 429 with Retry-After past the limit", async () => {
        const store = memoryRateStore();
        const app = appWith({ store, rows: { "rateLimit.ipPerMinute": 2 } });
        await request(app).get("/api/v1/nope").expect(404);
        await request(app).get("/api/v1/nope").expect(404);
        const res = await request(app).get("/api/v1/nope").expect(429);
        expect(res.headers["retry-after"]).toBe("43");
        expect(res.body).toEqual({
            error: {
                code: "RATE_LIMITED",
                message: "Too many requests; try again in 43 seconds",
                requestId: expect.any(String),
            },
        });
        expect(
            store.keys
                .filter((key) => !key.startsWith("route:"))
                .every((key) => key.startsWith("ip:"))
        ).toBe(true);
    });
    test("signed-in requests count per player with their own limit", async () => {
        const store = memoryRateStore();
        const app = appWith({
            store,
            player: felix,
            rows: { "rateLimit.ipPerMinute": 1, "rateLimit.playerPerMinute": 3 },
        });
        for (let i = 0; i < 3; i++) await request(app).get("/api/v1/nope").expect(404);
        await request(app).get("/api/v1/nope").expect(429);
        expect(store.keys.filter((key) => key.startsWith("player:"))).toEqual([
            "player:u1",
            "player:u1",
            "player:u1",
            "player:u1",
        ]);
    });
    test("uses X-Forwarded-For only when TRUST_PROXY_HOPS trusts the proxy", async () => {
        const direct = memoryRateStore();
        await request(appWith({ store: direct }))
            .get("/api/v1/nope")
            .set("X-Forwarded-For", "203.0.113.9");
        expect(direct.keys).not.toContain("ip:203.0.113.9");
        const proxied = memoryRateStore();
        await request(appWith({ store: proxied, trustProxyHops: 1 }))
            .get("/api/v1/nope")
            .set("X-Forwarded-For", "203.0.113.9");
        expect(proxied.keys).toContain("ip:203.0.113.9");
    });
    test("never limits /health", async () => {
        const store = memoryRateStore();
        const app = appWith({ store, rows: { "rateLimit.ipPerMinute": 1 } });
        for (let i = 0; i < 3; i++) await request(app).get("/health").expect(200);
        expect(store.keys).toEqual([]);
    });
    test("each route has its own limit per IP and user agent", async () => {
        const store = memoryRateStore();
        const app = appWith({
            store,
            rows: { "rateLimit.routePerMinute": { default: 2, routes: {} } },
        });
        const bot = (path: string) => request(app).get(path).set("User-Agent", "bot/1.0");
        await bot("/api/v1/nope").expect(404);
        await bot("/api/v1/nope").expect(404);
        await bot("/api/v1/nope").expect(429);
        await bot("/api/v1/other").expect(404);
        await request(app).get("/api/v1/nope").set("User-Agent", "Mozilla/5.0").expect(404);
    });
    test("ids share one bucket per route, and routes can override the default", async () => {
        const store = memoryRateStore();
        const app = appWith({
            store,
            rows: {
                "rateLimit.routePerMinute": {
                    default: 100,
                    routes: { "GET /api/v1/matches/:id": 1 },
                },
            },
        });
        await request(app).get("/api/v1/matches/11111111-1111-1111-1111-111111111111");
        const res = await request(app).get("/api/v1/matches/22222222-2222-2222-2222-222222222222");
        expect(res.status).toBe(429);
        const routes = store.keys.filter((key) => key.startsWith("route:"));
        expect(new Set(routes).size).toBe(1);
        expect(routes[0]).toMatch(/^route:GET \/api\/v1\/matches\/:id:[0-9a-f]{32}$/);
    });
    test("lets requests through when Redis is down", async () => {
        const store: RateLimitStore = { hit: () => Promise.reject(new Error("redis down")) };
        const app = appWith({ store, rows: { "rateLimit.ipPerMinute": 1 } });
        await request(app).get("/api/v1/nope").expect(404);
        await request(app).get("/api/v1/nope").expect(404);
    });
});
describe("rate limit keys", () => {
    const req = (path: string, method = "GET") => ({ path, method }) as Request;
    test("collapses ids, room codes, and avatar files to :id", () => {
        expect(routeKey(req("/api/v1/rooms/ABC234"))).toBe("GET /api/v1/rooms/:id");
        expect(routeKey(req("/api/v1/avatars/11111111-1111-1111-1111-111111111111.png"))).toBe(
            "GET /api/v1/avatars/:id"
        );
        expect(routeKey(req("/api/v1/puzzles/1792701/intent", "POST"))).toBe(
            "POST /api/v1/puzzles/:id/intent"
        );
        expect(routeKey(req("/api/v1/me/matches/"))).toBe("GET /api/v1/me/matches");
    });
    test("an all-letter room code in any case shares the room route's bucket", () => {
        for (const code of ["ABCDEF", "abcdef", "XyZwVu", "ABC234"])
            expect(routeKey(req(`/api/v1/rooms/${code}`))).toBe("GET /api/v1/rooms/:id");
    });
    test("our own six-letter route words stay literal, so per-route limits still apply", () => {
        expect(routeKey(req("/api/v1/rooms/public"))).toBe("GET /api/v1/rooms/public");
        expect(routeKey(req("/api/v1/me/avatar", "POST"))).toBe("POST /api/v1/me/avatar");
        expect(routeKey(req("/api/v1/realtime/ticket", "POST"))).toBe(
            "POST /api/v1/realtime/ticket"
        );
        const routes = Object.keys(CONFIG_REGISTRY["rateLimit.routePerMinute"].default.routes);
        for (const route of routes) {
            const [method = "", path = ""] = route.split(" ");
            const concrete = path.replace(":id", "11111111-1111-1111-1111-111111111111");
            expect(routeKey(req(concrete, method))).toBe(route);
        }
    });
});
