import request from "supertest";
import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { memoryJoinFailures } from "./lobby-fakes";
import { buildTestApp, baseEnvVars } from "../helpers";
import type { Player } from "@/modules/players/player";
import { clientMessageSchema } from "@/realtime/protocol";
import { createChatService } from "@/modules/chat/service/chat";
import { createGameService } from "@/modules/game/service/game";
import { createJoinGuard } from "@/realtime/service/join-guard";
import { createTicketService } from "@/realtime/service/tickets";
import { createRoomService } from "@/modules/rooms/service/rooms";
import { createVoiceService } from "@/modules/voice/service/voice";
import { createEmoteService } from "@/modules/emotes/service/emotes";
import { handleMessage, type Connection } from "@/realtime/handlers";
import { createConfigService } from "@/modules/config/service/config";
import { createRoomRepository } from "@/modules/rooms/repository/rooms";
import { createMatchStateRepository } from "@/modules/game/repository/game";
import { configRows, memoryStore, memoryTimers, memoryHistory } from "./fakes";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const felix: Player = { id: "u1", name: "Felix", image: null, emailVerified: true };

function services() {
    const store = memoryStore();
    const config = createConfigService({ repository: configRows(), logger });
    const rooms = createRoomService({ repository: createRoomRepository(store), config });
    const game = createGameService({
        matches: createMatchStateRepository(store),
        timers: memoryTimers(),
        history: memoryHistory(),
        config,
        logger,
        onFinished: () => Promise.resolve(),
    });
    return { store, config, rooms, game };
}

function appWith(player: Player | null) {
    const { rooms, config } = services();
    const tickets = createTicketService({
        tickets: { ttlSeconds: 30, issue: () => Promise.resolve("t-1") },
        publicWsUrl: "ws://127.0.0.1:6061/ws",
    });
    return buildTestApp({
        game: { lookupPlayer: () => Promise.resolve(player), rooms, config, tickets },
    });
}

describe("/api/v1 game routes", () => {
    test("room options come from platform_config", async () => {
        const res = await request(appWith(null)).get("/api/v1/rooms/options").expect(200);
        expect(res.body.turnTimerSeconds).toEqual({ options: [30, 60, 90, null], default: 60 });
    });
    test("creating a room needs a session and validates settings", async () => {
        await request(appWith(null)).post("/api/v1/rooms").send({}).expect(401);
        const app = appWith(felix);
        const created = await request(app)
            .post("/api/v1/rooms")
            .send({ settings: { maxPlayers: 3 } })
            .expect(201);
        expect(created.body.room).toMatchObject({ hostId: "u1", status: "lobby" });
        const bad = await request(app)
            .post("/api/v1/rooms")
            .send({ settings: { maxPlayers: "three" } })
            .expect(400);
        expect(bad.body.error.code).toBe("VALIDATION_ERROR");
        const missing = await request(app).get("/api/v1/rooms/ZZZZZZ").expect(404);
        expect(missing.body.error.code).toBe("ROOM_NOT_FOUND");
    });
    test("a room's seats and player ids are only shown to the players seated in it", async () => {
        const { rooms, config } = services();
        let viewer: Player | null = felix;
        const app = buildTestApp({
            game: {
                lookupPlayer: () => Promise.resolve(viewer),
                rooms,
                config,
                tickets: createTicketService({
                    tickets: { ttlSeconds: 30, issue: () => Promise.resolve("t") },
                    publicWsUrl: "ws://127.0.0.1:6061/ws",
                }),
            },
        });
        const { code } = await rooms.create(felix, {});
        const mine = await request(app).get(`/api/v1/rooms/${code}`).expect(200);
        expect(mine.body.room).toMatchObject({ code, hostId: "u1" });
        expect(mine.body.summary).toMatchObject({ code, host: { name: "Felix" } });
        viewer = { id: "u2", name: "Rosa", image: null, emailVerified: true };
        const stranger = await request(app).get(`/api/v1/rooms/${code}`).expect(200);
        viewer = null;
        const anonymous = await request(app).get(`/api/v1/rooms/${code}`).expect(200);
        for (const body of [stranger.body, anonymous.body]) {
            expect(body.room).toBeNull();
            expect(body.summary).toMatchObject({ code, seats: { taken: 1 } });
            expect(JSON.stringify(body)).not.toContain("u1");
        }
    });
    test("the catalogue has all 106 cards with art keys and supports ETags", async () => {
        const app = appWith(null);
        const res = await request(app).get("/api/v1/catalogue").expect(200);
        expect(res.body.cards).toHaveLength(106);
        expect(res.body.cards[0]).toMatchObject({ id: "money-1-a", art: "money-1" });
        await request(app)
            .get("/api/v1/catalogue")
            .set("If-None-Match", String(res.headers.etag))
            .expect(304);
    });
    test("app status, /me, and realtime tickets", async () => {
        const app = appWith(felix);
        expect((await request(app).get("/api/v1/app/status").expect(200)).body).toEqual({
            minClientVersion: "0.1.0",
            featureFlags: { coinTables: false, quickMatch: false },
        });
        expect((await request(app).get("/api/v1/me").expect(200)).body.player).toEqual(felix);
        expect((await request(app).post("/api/v1/realtime/ticket").expect(200)).body).toEqual({
            ticket: "t-1",
            url: "ws://127.0.0.1:6061/ws?ticket=t-1",
            expiresInSeconds: 30,
        });
        await request(appWith(null)).get("/api/v1/me").expect(401);
    });
    test("malformed JSON bodies get a 400", async () => {
        const res = await request(appWith(felix))
            .post("/api/v1/rooms")
            .set("Content-Type", "application/json")
            .send("{oops")
            .expect(400);
        expect(res.body.error.code).toBe("VALIDATION_ERROR");
    });
});
describe("socket handlers", () => {
    function connect(player: Player) {
        const sent: {
            type: string;
            [key: string]: unknown;
        }[] = [];
        const connection: Connection = {
            player,
            roomCode: null,
            send: (m) => sent.push(m as never),
        };
        return { connection, sent };
    }

    test("join, add a bot, start, and play an intent", async () => {
        const { rooms, game, config } = services();
        const deps = {
            rooms,
            game,
            emotes: createEmoteService({
                cooldowns: { take: () => Promise.resolve(true) },
                config,
            }),
            chat: createChatService({
                cooldowns: { take: () => Promise.resolve(true) },
                config,
            }),
            voice: createVoiceService({
                roster: {
                    list: () => Promise.resolve([]),
                    join: (_code, peer) => Promise.resolve([peer]),
                    leave: () => Promise.resolve([]),
                    mute: () => Promise.resolve([]),
                    clear: () => Promise.resolve(),
                },
            }),
            joinGuard: createJoinGuard({ failures: memoryJoinFailures(), config }),
            joinRoom: (c: Connection, code: string) => {
                c.roomCode = code;
            },
            leaveRoom: (c: Connection) => {
                c.roomCode = null;
            },
            broadcastRoom: () => Promise.resolve(),
            broadcast: () => undefined,
            kickPlayer: () => undefined,
        };
        const { code } = await rooms.create(felix, { turnSeconds: null });
        const { connection, sent } = connect(felix);
        await handleMessage(deps, connection, { type: "room.join", code });
        await handleMessage(deps, connection, { type: "room.addBot", level: "easy" });
        await handleMessage(deps, connection, { type: "room.start" });
        const room = await rooms.get(code);
        expect(room.status).toBe("playing");
        await handleMessage(deps, connection, {
            type: "intent",
            intent: { kind: "respond", targetSeat: 1 },
        });
        await handleMessage(deps, connection, { type: "ping" });
        expect(sent.map((m) => m.type)).toEqual(expect.arrayContaining(["error", "pong"]));
        expect(sent.find((m) => m.type === "error")).toMatchObject({ code: "WRONG_PHASE" });
        const lonely = connect({ ...felix, id: "u2" });
        const refused = await handleMessage(deps, lonely.connection, { type: "room.start" }).catch(
            (e: unknown) => e
        );
        expect(refused).toMatchObject({ code: "CONFLICT" });
    });
    test("the protocol rejects unknown or malformed messages", () => {
        expect(clientMessageSchema.safeParse({ type: "room.join", code: "abcdef" }).data).toEqual({
            type: "room.join",
            code: "ABCDEF",
        });
        expect(
            clientMessageSchema.safeParse({ type: "intent", intent: { kind: "teleport" } }).success
        ).toBe(false);
        expect(clientMessageSchema.safeParse({ type: "hack" }).success).toBe(false);
        expect(
            clientMessageSchema.safeParse({
                type: "intent",
                intent: { kind: "bank", cardId: "money-99-z" },
            }).success
        ).toBe(false);
    });
});
