import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import type { Player } from "@/modules/players/player";
import { clientMessageSchema } from "@/realtime/protocol";
import { createChatService } from "@/modules/chat/service/chat";
import { createGameService } from "@/modules/game/service/game";
import { createJoinGuard } from "@/realtime/service/join-guard";
import { createRoomService } from "@/modules/rooms/service/rooms";
import { createVoiceService } from "@/modules/voice/service/voice";
import { createEmoteService } from "@/modules/emotes/service/emotes";
import { createConfigService } from "@/modules/config/service/config";
import { createRoomRepository } from "@/modules/rooms/repository/rooms";
import { createMatchStateRepository } from "@/modules/game/repository/game";
import { configRows, memoryStore, memoryTimers, memoryHistory } from "./fakes";
import type { VoicePeer, VoiceRoster } from "@/modules/voice/repository/voice";
import { memoryKickList, memoryCooldowns, memoryJoinFailures } from "./lobby-fakes";
import { handleMessage, type Connection, type HandlerDeps } from "@/realtime/handlers";

function memoryVoiceRoster(): VoiceRoster {
    const rooms = new Map<string, Map<string, VoicePeer>>();
    const of = (code: string) => {
        const row = rooms.get(code) ?? new Map();
        rooms.set(code, row);
        return row;
    };
    return {
        list: (code) => Promise.resolve([...of(code).values()].sort((a, b) => a.seat - b.seat)),
        join: (code, peer) => {
            of(code).set(peer.playerId, peer);
            return Promise.resolve([...of(code).values()].sort((a, b) => a.seat - b.seat));
        },
        leave: (code, playerId) => {
            of(code).delete(playerId);
            return Promise.resolve([...of(code).values()].sort((a, b) => a.seat - b.seat));
        },
        mute: (code, playerId, muted) => {
            const peer = of(code).get(playerId);
            if (!peer) return Promise.resolve(null);
            of(code).set(playerId, { ...peer, muted });
            return Promise.resolve([...of(code).values()].sort((a, b) => a.seat - b.seat));
        },
        clear: (code) => {
            rooms.delete(code);
            return Promise.resolve();
        },
    };
}

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const felix: Player = { id: "u1", name: "Felix", image: null, emailVerified: true };

const rosa: Player = { id: "u2", name: "Rosa", image: null, emailVerified: true };

const kai: Player = { id: "u3", name: "Kai", image: null, emailVerified: true };

function world(rows: Record<string, unknown> = {}) {
    const store = memoryStore();
    const config = createConfigService({ repository: configRows(rows), logger });
    const kicks = memoryKickList();
    const rooms = createRoomService({ repository: createRoomRepository(store), config, kicks });
    const clock = { now: 0 };
    const emotes = createEmoteService({ cooldowns: memoryCooldowns(clock), config });
    const chat = createChatService({ cooldowns: memoryCooldowns(clock), config });
    const voice = createVoiceService({ roster: memoryVoiceRoster() });
    const game = createGameService({
        matches: createMatchStateRepository(store),
        timers: memoryTimers(),
        history: memoryHistory(),
        config,
        logger,
        onFinished: () => Promise.resolve(),
    });
    const broadcasts: {
        code: string;
        message: object;
    }[] = [];
    const kicked: string[] = [];
    const deps: HandlerDeps = {
        rooms,
        game,
        emotes,
        chat,
        voice,
        joinGuard: createJoinGuard({ failures: memoryJoinFailures(), config }),
        joinRoom: (c, code) => {
            c.roomCode = code;
        },
        leaveRoom: (c) => {
            c.roomCode = null;
        },
        broadcastRoom: () => Promise.resolve(),
        broadcast: (code, message) => void broadcasts.push({ code, message }),
        kickPlayer: (code, playerId) => void kicked.push(`${code}:${playerId}`),
    };
    return { config, rooms, kicks, clock, deps, broadcasts, kicked };
}

function connect(player: Player) {
    const sent: {
        type: string;
        [key: string]: unknown;
    }[] = [];
    const connection: Connection = { player, roomCode: null, send: (m) => sent.push(m as never) };
    return { connection, sent };
}

const errorOf = (promise: Promise<unknown>) =>
    promise.then(
        () => null,
        (e: unknown) => e
    );

async function lobbyOf(w: ReturnType<typeof world>, guests: Player[], bots = 0) {
    const room = await w.rooms.create(felix, {});
    const host = connect(felix);
    await handleMessage(w.deps, host.connection, { type: "room.join", code: room.code });
    const others = [];
    for (const guest of guests) {
        const other = connect(guest);
        await handleMessage(w.deps, other.connection, { type: "room.join", code: room.code });
        others.push(other);
    }
    for (let i = 0; i < bots; i++)
        await handleMessage(w.deps, host.connection, { type: "room.addBot", level: "easy" });
    return { code: room.code, host, others };
}

const readyAll = async (
    w: ReturnType<typeof world>,
    others: {
        connection: Connection;
    }[]
) => {
    for (const other of others)
        await handleMessage(w.deps, other.connection, { type: "room.ready", ready: true });
};

describe("new platform_config keys", () => {
    test("default, can be overridden, and fall back when invalid", async () => {
        const defaults = createConfigService({ repository: configRows(), logger });
        expect(await defaults.get("rooms.requireReady")).toBe(true);
        expect(await defaults.get("emotes.cooldownMs")).toBe(3000);
        expect(await defaults.get("emotes.options")).toEqual([
            "gg",
            "nice",
            "oops",
            "wow",
            "thinking",
            "laugh",
        ]);
        const tuned = createConfigService({
            repository: configRows({ "emotes.cooldownMs": 5000, "emotes.options": ["Bad Id!"] }),
            logger,
        });
        expect(await tuned.get("emotes.cooldownMs")).toBe(5000);
        expect(await tuned.get("emotes.options")).toContain("gg");
    });
    test("room options carry the lobby values clients need, and no Friend-mode quota", async () => {
        const options = await world().rooms.options();
        expect(options).not.toHaveProperty("friend");
        expect(options).toMatchObject({
            requireReady: true,
            emotes: { options: expect.arrayContaining(["gg"]), cooldownMs: 3000 },
        });
    });
});
describe("ready checks", () => {
    test("people start unready, bots ready; only seated players can toggle", async () => {
        const w = world();
        const { code, others } = await lobbyOf(w, [rosa], 1);
        let room = await w.rooms.get(code);
        expect(room.seats.map((s) => s.ready)).toEqual([false, false, true]);
        await readyAll(w, others);
        room = await w.rooms.get(code);
        expect(room.seats.map((s) => s.ready)).toEqual([false, true, true]);
        expect(await errorOf(w.rooms.setReady(code, "stranger", true))).toMatchObject({
            code: "FORBIDDEN",
        });
    });
    test("the host can only start once every other person is ready", async () => {
        const w = world();
        const { code, host, others } = await lobbyOf(w, [rosa, kai]);
        const start = () => handleMessage(w.deps, host.connection, { type: "room.start" });
        expect(await errorOf(start())).toMatchObject({
            code: "PLAYERS_NOT_READY",
            message: "Waiting for Rosa and Kai to get ready",
        });
        await readyAll(w, others.slice(0, 1));
        expect(await errorOf(start())).toMatchObject({ message: "Waiting for Kai to get ready" });
        await readyAll(w, others);
        await start();
        expect((await w.rooms.get(code)).status).toBe("playing");
    });
    test("rooms.requireReady off lets the host start right away", async () => {
        const w = world({ "rooms.requireReady": false });
        const { code, host } = await lobbyOf(w, [rosa, kai]);
        await handleMessage(w.deps, host.connection, { type: "room.start" });
        expect((await w.rooms.get(code)).status).toBe("playing");
    });
    test("changing settings or returning from a match unreadies everyone", async () => {
        const w = world();
        const { code, others } = await lobbyOf(w, [rosa]);
        await readyAll(w, others);
        const same = await w.rooms.updateSettings(code, felix.id, {});
        expect(same.seats[1]?.ready).toBe(true);
        const changed = await w.rooms.updateSettings(code, felix.id, { timeLimit: "10m" });
        expect(changed.seats[1]?.ready).toBe(false);
        await readyAll(w, others);
        await w.rooms.setStatus(code, "playing", "m1");
        const back = await w.rooms.setStatus(code, "lobby", "m1");
        expect(back.seats.map((s) => s.ready)).toEqual([false, false]);
    });
});
describe("kicks", () => {
    test("removing a person kicks them and blocks rejoining that room", async () => {
        const w = world({ "rooms.kickBlockSeconds": 600 });
        const { code, host, others } = await lobbyOf(w, [rosa], 1);
        await handleMessage(w.deps, host.connection, { type: "room.removeSeat", seat: 1 });
        expect(w.kicked).toEqual([`${code}:${rosa.id}`]);
        expect(w.kicks.ttls).toEqual([600]);
        expect((await w.rooms.get(code)).seats.map((s) => s.name)).toEqual(["Felix", "Rio (bot)"]);
        const rejoin = handleMessage(w.deps, others[0]?.connection ?? host.connection, {
            type: "room.join",
            code,
        });
        expect(await errorOf(rejoin)).toMatchObject({ code: "ROOM_UNAVAILABLE" });
    });
    test("removing a bot isn't a kick, and only the host can remove seats", async () => {
        const w = world();
        const { code, host, others } = await lobbyOf(w, [rosa], 1);
        const guest = others[0]?.connection ?? host.connection;
        const denied = handleMessage(w.deps, guest, { type: "room.removeSeat", seat: 2 });
        expect(await errorOf(denied)).toMatchObject({ code: "FORBIDDEN" });
        await handleMessage(w.deps, host.connection, { type: "room.removeSeat", seat: 2 });
        expect(w.kicked).toEqual([]);
        expect((await w.rooms.get(code)).seats).toHaveLength(2);
    });
});
describe("emotes", () => {
    test("broadcast to the room with the sender's seat, once per cooldown", async () => {
        const w = world();
        const { code, others } = await lobbyOf(w, [rosa]);
        const guest = others[0]?.connection;
        if (!guest) throw new Error("no guest");
        await handleMessage(w.deps, guest, { type: "game.emote", emote: "gg" });
        expect(w.broadcasts).toEqual([
            { code, message: { type: "game.emote", seat: 1, emote: "gg" } },
        ]);
        const again = handleMessage(w.deps, guest, { type: "game.emote", emote: "wow" });
        expect(await errorOf(again)).toMatchObject({ code: "RATE_LIMITED" });
        w.clock.now = 3000;
        await handleMessage(w.deps, guest, { type: "game.emote", emote: "wow" });
        expect(w.broadcasts).toHaveLength(2);
    });
    test("rejects emotes that aren't in emotes.options and players without a seat", async () => {
        const w = world();
        const { code, host } = await lobbyOf(w, []);
        const bad = handleMessage(w.deps, host.connection, { type: "game.emote", emote: "rude" });
        expect(await errorOf(bad)).toMatchObject({ code: "VALIDATION_ERROR" });
        const room = await w.rooms.get(code);
        const deps = createEmoteService({
            cooldowns: { take: () => Promise.resolve(true) },
            config: w.config,
        });
        expect(await errorOf(deps.send(room, "stranger", "gg"))).toMatchObject({
            code: "FORBIDDEN",
        });
    });
    test("the protocol accepts room.ready and game.emote", () => {
        expect(clientMessageSchema.safeParse({ type: "room.ready", ready: true }).success).toBe(
            true
        );
        expect(clientMessageSchema.safeParse({ type: "room.ready" }).success).toBe(false);
        expect(clientMessageSchema.safeParse({ type: "game.emote", emote: "gg" }).success).toBe(
            true
        );
        expect(
            clientMessageSchema.safeParse({ type: "game.emote", emote: "x".repeat(40) }).success
        ).toBe(false);
    });
    test("the protocol accepts chat and voice messages", () => {
        expect(
            clientMessageSchema.safeParse({ type: "chat.send", text: "nice deal" }).success
        ).toBe(true);
        expect(clientMessageSchema.safeParse({ type: "voice.join" }).success).toBe(true);
        expect(clientMessageSchema.safeParse({ type: "voice.mute", muted: true }).success).toBe(
            true
        );
        expect(
            clientMessageSchema.safeParse({
                type: "voice.signal",
                toPlayerId: "u2",
                data: { kind: "bye" },
            }).success
        ).toBe(true);
    });
    test("chat broadcasts a trimmed message with the sender's seat", async () => {
        const w = world();
        const { code, host } = await lobbyOf(w, [rosa]);
        w.broadcasts.length = 0;
        await handleMessage(w.deps, host.connection, {
            type: "chat.send",
            text: "  hello table  ",
        });
        expect(w.broadcasts.at(-1)?.message).toMatchObject({
            type: "chat.message",
            name: "Felix",
            text: "hello table",
            seat: 0,
        });
        expect(code).toHaveLength(6);
    });
    test("chat still broadcasts when durable storage fails", async () => {
        const w = world();
        w.deps.chat = createChatService({
            cooldowns: memoryCooldowns({ now: 0 }),
            config: createConfigService({ repository: configRows({}), logger }),
            messages: {
                append: () => Promise.reject(new Error("db down")),
                recent: () => Promise.resolve([]),
            },
        });
        const { host } = await lobbyOf(w, [rosa]);
        w.broadcasts.length = 0;
        await handleMessage(w.deps, host.connection, { type: "chat.send", text: "still live" });
        expect(w.broadcasts.at(-1)?.message).toMatchObject({
            type: "chat.message",
            text: "still live",
            name: "Felix",
        });
    });
    test("joining sends chat.history when messages are stored", async () => {
        const stored = [
            {
                id: "m1",
                roomCode: "AB12CD",
                matchId: null,
                seat: 0,
                playerId: "u1",
                name: "Felix",
                text: "welcome",
                at: "2026-10-27T05:00:00.000Z",
            },
        ];
        const w = world();
        w.deps.chat = createChatService({
            cooldowns: memoryCooldowns({ now: 0 }),
            config: createConfigService({ repository: configRows({}), logger }),
            messages: {
                append: (message) => Promise.resolve({ id: "m2", ...message }),
                recent: () => Promise.resolve(stored),
            },
        });
        const room = await w.rooms.create(felix, {});
        const host = connect(felix);
        const sent: object[] = [];
        const originalSend = host.connection.send;
        host.connection.send = (message: object) => {
            sent.push(message);
            originalSend(message);
        };
        await handleMessage(w.deps, host.connection, { type: "room.join", code: room.code });
        expect(sent.some((m) => (m as { type?: string }).type === "chat.history")).toBe(true);
        const history = sent.find((m) => (m as { type?: string }).type === "chat.history") as {
            messages: typeof stored;
        };
        expect(history.messages).toEqual(stored);
    });
});
describe("free rooms", () => {
    test("two people can start with no bots, from rooms.playerCounts.min", async () => {
        const w = world();
        const { code, host, others } = await lobbyOf(w, [rosa]);
        await readyAll(w, others);
        await handleMessage(w.deps, host.connection, { type: "room.start" });
        expect((await w.rooms.get(code)).status).toBe("playing");
    });
    test("any number of people up to the room size, every day, with no quota", async () => {
        const w = world();
        for (let match = 0; match < 3; match++) {
            const { code, host, others } = await lobbyOf(w, [rosa, kai]);
            await readyAll(w, others);
            await handleMessage(w.deps, host.connection, { type: "room.start" });
            expect((await w.rooms.get(code)).status).toBe("playing");
        }
    });
    test("one seat alone still can't start", async () => {
        const w = world();
        const { host } = await lobbyOf(w, []);
        const start = handleMessage(w.deps, host.connection, { type: "room.start" });
        expect(await errorOf(start)).toMatchObject({ code: "CONFLICT" });
    });
});
