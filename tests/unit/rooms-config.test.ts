import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { createRoomService } from "@/modules/rooms/service/rooms";
import { configRows, memoryStore, memoryPublicIndex } from "./fakes";
import { createConfigService } from "@/modules/config/service/config";
import { createRoomRepository } from "@/modules/rooms/repository/rooms";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const host = { id: "host", name: "Felix", image: null, emailVerified: true };

const guest = { id: "guest", name: "Rosa", image: null, emailVerified: true };

function rooms(rows: Record<string, unknown> = {}) {
    const config = createConfigService({ repository: configRows(rows), logger });
    return createRoomService({
        repository: createRoomRepository(memoryStore(), memoryPublicIndex()),
        config,
        now: () => 1,
    });
}

const errorOf = (promise: Promise<unknown>) =>
    promise.then(
        () => null,
        (e: unknown) => e
    );

describe("config service", () => {
    test("reads valid rows and falls back to the registry default otherwise", async () => {
        const config = createConfigService({
            repository: configRows({
                "game.seatHoldSeconds": 120,
                "game.awayAfterIdleTurns": "lots",
            }),
            logger,
        });
        expect(await config.get("game.seatHoldSeconds")).toBe(120);
        expect(await config.get("game.awayAfterIdleTurns")).toBe(2);
        expect(await config.get("rooms.playerCounts")).toEqual({ min: 2, max: 5 });
    });
    test("keeps serving the last values when the table can't be read", async () => {
        let calls = 0;
        const repository = {
            loadGlobal: () =>
                calls++ === 0
                    ? Promise.resolve(new Map([["game.seatHoldSeconds", 25]]))
                    : Promise.reject(new Error("db down")),
        };
        let time = 0;
        const config = createConfigService({ repository, logger, cacheMs: 10, now: () => time });
        expect(await config.get("game.seatHoldSeconds")).toBe(25);
        time = 100;
        expect(await config.get("game.seatHoldSeconds")).toBe(25);
    });
});
describe("room service", () => {
    test("creates a lobby with the host in seat 0 and config defaults", async () => {
        const room = await rooms().create(host, {});
        expect(room.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
        expect(room.seats).toEqual([
            {
                seat: 0,
                kind: "human",
                playerId: "host",
                name: "Felix",
                image: null,
                botLevel: null,
                ready: false,
            },
        ]);
        expect(room.settings).toEqual({
            maxPlayers: 5,
            timeLimit: "untilWin",
            turnSeconds: 60,
            responseSeconds: 25,
            teams: false,
            setsToWin: 3,
            cashToWin: 15,
            visibility: "private",
        });
    });
    test("rejects settings outside the configured options", async () => {
        const service = rooms();
        expect(await errorOf(service.create(host, { turnSeconds: 45 }))).toMatchObject({
            code: "VALIDATION_ERROR",
        });
        expect(await errorOf(service.create(host, { maxPlayers: 9 }))).toMatchObject({
            code: "VALIDATION_ERROR",
        });
        expect(await errorOf(service.create(host, { teams: true, maxPlayers: 3 }))).toMatchObject({
            code: "VALIDATION_ERROR",
        });
        expect(await errorOf(service.create(host, { setsToWin: 5 }))).toMatchObject({
            code: "VALIDATION_ERROR",
        });
        expect(await errorOf(service.create(host, { cashToWin: 12 }))).toMatchObject({
            code: "VALIDATION_ERROR",
        });
        const goals = await service.create(host, { setsToWin: 2, cashToWin: 20 });
        expect(goals.settings).toMatchObject({ setsToWin: 2, cashToWin: 20 });
        const limited = rooms({ "rooms.turnTimerSeconds": { options: [45], default: 45 } });
        expect((await limited.create(host, { turnSeconds: 45 })).settings.turnSeconds).toBe(45);
    });
    test("in Teams, seats join the smaller team and the host can move or swap them", async () => {
        const service = rooms();
        const { code } = await service.create(host, { teams: true, maxPlayers: 4 });
        await service.join(code, guest);
        await service.addBot(code, "host", "easy");
        let room = await service.addBot(code, "host", "normal");
        expect(room.seats.map((s) => s.team)).toEqual([0, 1, 0, 1]);
        room = await service.moveSeat(code, "host", { seat: 1, team: 0, swapWith: 2 });
        expect(room.seats.map((s) => s.team)).toEqual([0, 0, 1, 1]);
        expect(await errorOf(service.moveSeat(code, "host", { seat: 3, team: 0 }))).toMatchObject({
            code: "CONFLICT",
        });
        expect(
            await errorOf(service.moveSeat(code, "guest", { seat: 2, team: 0, swapWith: 1 }))
        ).toMatchObject({ code: "FORBIDDEN" });
        const playing = await service.setStatus(code, "playing", "m1");
        expect(playing.seats.map((s) => [s.name, s.team])).toEqual([
            ["Felix", 0],
            [room.seats[2]?.name, 1],
            ["Rosa", 0],
            [room.seats[3]?.name, 1],
        ]);
        expect(playing.seats.map((s) => s.seat)).toEqual([0, 1, 2, 3]);
    });
    test("turning Teams off clears every seat's team", async () => {
        const service = rooms();
        const { code } = await service.create(host, { teams: true, maxPlayers: 4 });
        await service.join(code, guest);
        const room = await service.updateSettings(code, "host", { teams: false });
        expect(room.seats.every((s) => s.team === undefined)).toBe(true);
    });
    test("lets players join until the room is full, then refuses", async () => {
        const service = rooms();
        const { code } = await service.create(host, { maxPlayers: 2 });
        const joined = await service.join(code.toLowerCase(), guest);
        expect(joined.seats.map((s) => s.name)).toEqual(["Felix", "Rosa"]);
        expect((await service.join(code, guest)).seats).toHaveLength(2);
        expect(await errorOf(service.join(code, { ...guest, id: "third" }))).toMatchObject({
            code: "ROOM_FULL",
        });
        expect(await errorOf(service.get("NOPE22"))).toMatchObject({ code: "ROOM_NOT_FOUND" });
    });
    test("only the host adds bots, removes seats, and changes settings", async () => {
        const service = rooms();
        const { code } = await service.create(host, {});
        await service.join(code, guest);
        expect(await errorOf(service.addBot(code, "guest", "easy"))).toMatchObject({
            code: "FORBIDDEN",
        });
        const withBot = await service.addBot(code, "host", "shark");
        expect(withBot.seats[2]).toMatchObject({
            kind: "bot",
            botLevel: "shark",
            name: "Rio (bot)",
            image: "/bots/rio.jpg",
        });
        const removed = await service.removeSeat(code, "host", 1);
        expect(removed.kicked).toBe("guest");
        expect(removed.room.seats.map((s) => s.seat)).toEqual([0, 1]);
        expect(await errorOf(service.removeSeat(code, "host", 0))).toMatchObject({
            code: "FORBIDDEN",
        });
        expect(
            (await service.updateSettings(code, "host", { timeLimit: "10m" })).settings.timeLimit
        ).toBe("10m");
    });
    test("hands the room to another human when the host leaves", async () => {
        const service = rooms();
        const { code } = await service.create(host, {});
        await service.join(code, guest);
        const after = await service.leave(code, "host");
        expect(after.hostId).toBe("guest");
        expect(after.seats).toEqual([
            {
                seat: 0,
                kind: "human",
                playerId: "guest",
                name: "Rosa",
                image: null,
                botLevel: null,
                ready: false,
            },
        ]);
    });
    test("closes the lobby once a match starts", async () => {
        const service = rooms();
        const { code } = await service.create(host, {});
        await service.setStatus(code, "playing", "m1");
        expect(await errorOf(service.join(code, guest))).toMatchObject({ code: "ROOM_STARTED" });
        expect(await errorOf(service.addBot(code, "host", "easy"))).toMatchObject({
            code: "ROOM_STARTED",
        });
    });
    test("closes the room once the last person leaves the lobby", async () => {
        const service = rooms();
        const { code } = await service.create(host, { visibility: "public" });
        await service.addBot(code, "host", "easy");
        expect(await service.listPublic()).toHaveLength(1);
        await service.leave(code, "host");
        expect(await errorOf(service.get(code))).toMatchObject({ code: "ROOM_NOT_FOUND" });
        expect(await service.listPublic()).toEqual([]);
    });
    test("lists open public rooms only, and drops them once full, started, or private", async () => {
        const service = rooms();
        const hidden = await service.create(host, {});
        const open = await service.create(host, { visibility: "public", maxPlayers: 2 });
        expect(hidden.settings.visibility).toBe("private");
        expect(await service.listPublic()).toEqual([
            {
                code: open.code,
                host: { name: "Felix", image: null },
                seats: { taken: 1, max: 2, bots: 0 },
                timeLimit: open.settings.timeLimit,
                turnSeconds: open.settings.turnSeconds,
                teams: false,
                setsToWin: 3,
                cashToWin: 15,
                createdAt: 1,
            },
        ]);
        await service.join(open.code, guest);
        expect(await service.listPublic()).toEqual([]);
        await service.leave(open.code, "guest");
        expect(await service.listPublic()).toHaveLength(1);
        await service.updateSettings(open.code, "host", { visibility: "private" });
        expect(await service.listPublic()).toEqual([]);
        await service.updateSettings(open.code, "host", { visibility: "public" });
        await service.setStatus(open.code, "playing", "m1");
        expect(await service.listPublic()).toEqual([]);
    });
});
