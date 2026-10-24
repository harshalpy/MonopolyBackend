import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import { AppError } from "@/lib/errors";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { memoryJoinFailures } from "./lobby-fakes";
import { take, createBucket } from "@/realtime/token-bucket";
import { createJoinGuard } from "@/realtime/service/join-guard";
import { createConfigService } from "@/modules/config/service/config";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const errorOf = (promise: Promise<unknown>) =>
    promise.then(
        () => null,
        (e: unknown) => e
    );

describe("token bucket", () => {
    test("allows a burst, then refills at the rate", () => {
        const bucket = createBucket({ rate: 2, burst: 3 }, 0);
        expect([take(bucket, 0), take(bucket, 0), take(bucket, 0)]).toEqual([true, true, true]);
        expect(take(bucket, 0)).toBe(false);
        expect(take(bucket, 499)).toBe(false);
        expect(take(bucket, 500)).toBe(true);
        expect(take(bucket, 10000)).toBe(true);
        expect(bucket.tokens).toBeLessThanOrEqual(3);
    });
});
describe("room join guard", () => {
    const guardWith = (rows: Record<string, unknown> = {}) =>
        createJoinGuard({
            failures: memoryJoinFailures(),
            config: createConfigService({ repository: configRows(rows), logger }),
        });
    test("missing, full, started, and kicked rooms all get the same answer", async () => {
        const guard = guardWith();
        const refusals = [
            new AppError(404, "ROOM_NOT_FOUND", "That room code doesn't exist"),
            new AppError(409, "ROOM_FULL", "This room is full"),
            new AppError(409, "ROOM_STARTED", "The match has already started"),
            new AppError(403, "ROOM_KICKED", "The host removed you from this room"),
        ];
        const answers = await Promise.all(
            refusals.map((refusal) => errorOf(guard.join("u1", () => Promise.reject(refusal))))
        );
        const shapes = answers.map((e) => (e instanceof AppError ? [e.code, e.message] : e));
        expect(new Set(shapes.map((s) => JSON.stringify(s))).size).toBe(1);
        expect(answers[0]).toMatchObject({ code: "ROOM_UNAVAILABLE" });
    });
    test("other errors pass through and don't count as failed joins", async () => {
        const guard = guardWith({ "realtime.failedJoinsPerMinute": 1 });
        const conflict = AppError.conflict("The room changed too quickly; try again");
        expect(await errorOf(guard.join("u1", () => Promise.reject(conflict)))).toBe(conflict);
        expect(await guard.join("u1", () => Promise.resolve("joined"))).toBe("joined");
    });
    test("a player past realtime.failedJoinsPerMinute is refused before trying", async () => {
        const guard = guardWith({ "realtime.failedJoinsPerMinute": 2 });
        const missing = () => Promise.reject(new AppError(404, "ROOM_NOT_FOUND", "gone"));
        await errorOf(guard.join("u1", missing));
        await errorOf(guard.join("u1", missing));
        let tried = false;
        const blocked = await errorOf(
            guard.join("u1", () => {
                tried = true;
                return Promise.resolve("joined");
            })
        );
        expect(blocked).toMatchObject({ status: 429, code: "RATE_LIMITED" });
        expect(tried).toBe(false);
        expect(await guard.join("u2", () => Promise.resolve("joined"))).toBe("joined");
    });
});
describe("new limit keys in platform_config", () => {
    test("default, can be overridden, and fall back when invalid", async () => {
        const read = (rows: Record<string, unknown>) =>
            createConfigService({ repository: configRows(rows), logger });
        const defaults = read({});
        expect(await defaults.get("realtime.messagesPerSecond")).toEqual({ rate: 5, burst: 20 });
        expect(await defaults.get("realtime.maxQueuedMessages")).toBe(20);
        expect(await defaults.get("realtime.failedJoinsPerMinute")).toBe(10);
        expect(await defaults.get("auth.resetsPerEmailPerHour")).toBe(3);
        const tuned = read({
            "realtime.messagesPerSecond": { rate: 2, burst: 4 },
            "realtime.maxQueuedMessages": 5,
            "realtime.failedJoinsPerMinute": 3,
            "auth.resetsPerEmailPerHour": 1,
        });
        expect(await tuned.get("realtime.messagesPerSecond")).toEqual({ rate: 2, burst: 4 });
        expect(await tuned.get("realtime.maxQueuedMessages")).toBe(5);
        expect(await tuned.get("realtime.failedJoinsPerMinute")).toBe(3);
        expect(await tuned.get("auth.resetsPerEmailPerHour")).toBe(1);
        const invalid = read({
            "realtime.messagesPerSecond": { rate: 0, burst: 0 },
            "realtime.maxQueuedMessages": -1,
            "realtime.failedJoinsPerMinute": "lots",
            "auth.resetsPerEmailPerHour": 0,
        });
        expect(await invalid.get("realtime.messagesPerSecond")).toEqual({ rate: 5, burst: 20 });
        expect(await invalid.get("realtime.maxQueuedMessages")).toBe(20);
        expect(await invalid.get("realtime.failedJoinsPerMinute")).toBe(10);
        expect(await invalid.get("auth.resetsPerEmailPerHour")).toBe(3);
    });
});
