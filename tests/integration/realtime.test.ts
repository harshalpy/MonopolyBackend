import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { createRedis } from "@/redis/client";
import { startGateway } from "@/realtime/gateway";
import { createJsonStore } from "@/redis/json-store";
import { createRedisFanout } from "@/realtime/fanout";
import type { Player } from "@/modules/players/player";
import { afterAll, describe, expect, test } from "bun:test";
import { createChatService } from "@/modules/chat/service/chat";
import { createGameService } from "@/modules/game/service/game";
import { createJoinGuard } from "@/realtime/service/join-guard";
import { createRoomService } from "@/modules/rooms/service/rooms";
import { createVoiceService } from "@/modules/voice/service/voice";
import { createChatCooldowns } from "@/modules/chat/repository/chat";
import { createEmoteService } from "@/modules/emotes/service/emotes";
import { createVoiceRoster } from "@/modules/voice/repository/voice";
import { createConfigService } from "@/modules/config/service/config";
import { createTicketRepository } from "@/realtime/repository/tickets";
import { createEmoteCooldowns } from "@/modules/emotes/repository/emotes";
import { createMatchStateRepository } from "@/modules/game/repository/game";
import { createJoinFailureRepository } from "@/realtime/repository/join-failures";
import { createKickList, createRoomRepository } from "@/modules/rooms/repository/rooms";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const logger = createLogger(env);

const redis = createRedis(env, logger);

const run = crypto.randomUUID();

const channel = `it:realtime:${run}`;

const host: Player = { id: `it-host-${run}`, name: "Felix", image: null, emailVerified: true };

const guest: Player = { id: `it-guest-${run}`, name: "Rosa", image: null, emailVerified: true };

const cleanup: string[] = [];

const handles: {
    stop: () => Promise<void>;
    close: () => void;
}[] = [];

afterAll(async () => {
    for (const handle of handles) {
        await handle.stop();
        handle.close();
    }
    if (cleanup.length > 0) await redis.client.del(...cleanup);
    redis.close();
});

const config = createConfigService({
    repository: { loadGlobal: () => Promise.resolve(new Map()) },
    logger,
});

const store = createJsonStore(redis.client);

const rooms = createRoomService({
    repository: createRoomRepository(store),
    config,
    kicks: createKickList(redis.client),
});

const tickets = createTicketRepository(redis.client);

function instance(gatewayConfig = config) {
    const pubsub = createRedis(env, logger);
    const game = createGameService({
        matches: createMatchStateRepository(store),
        timers: {
            schedule: () => Promise.resolve(),
            claimDue: () => Promise.resolve([]),
            ack: () => Promise.resolve(),
        },
        history: { saveFinished: () => Promise.resolve() },
        config,
        logger,
        onFinished: () => Promise.resolve(),
    });
    const gateway = startGateway({
        rooms,
        game,
        emotes: createEmoteService({ cooldowns: createEmoteCooldowns(redis.client), config }),
        chat: createChatService({ cooldowns: createChatCooldowns(redis.client), config }),
        voice: createVoiceService({ roster: createVoiceRoster(redis.client) }),
        joinGuard: createJoinGuard({
            failures: createJoinFailureRepository(redis.client),
            config: gatewayConfig,
        }),
        tickets,
        logger,
        config: gatewayConfig,
        allowedOrigins: [],
        host: "127.0.0.1",
        port: 0,
        fanout: createRedisFanout({
            publisher: redis.client,
            subscriber: pubsub.client,
            logger,
            channel,
        }),
    });
    handles.push({
        stop: () => gateway.stop(),
        close: () => {
            pubsub.close();
        },
    });
    return gateway;
}

interface Message {
    type: string;
    [key: string]: unknown;
}

async function client(port: number | undefined, player: Player) {
    const ticket = await tickets.issue(player);
    const socket = new WebSocket(`ws://127.0.0.1:${port ?? 0}/ws?ticket=${ticket}`);
    const inbox: Message[] = [];
    socket.addEventListener("message", (e) => inbox.push(JSON.parse(String(e.data)) as Message));
    await new Promise((resolve, reject) => {
        socket.addEventListener("open", resolve);
        socket.addEventListener("error", reject);
    });
    const send = (message: object) => {
        socket.send(JSON.stringify(message));
    };

    async function next(type: string, timeoutMs = 2000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const index = inbox.findIndex((m) => m.type === type);
            if (index >= 0) return inbox.splice(index, 1)[0];
            await Bun.sleep(10);
        }
        throw new Error(`No ${type} within ${timeoutMs}ms; got ${inbox.map((m) => m.type).join()}`);
    }

    return { socket, send, next, inbox };
}

describe("WebSocket gateways sharing rooms through Redis pub/sub", () => {
    test("emotes, ready checks, and kicks reach a player on another instance", async () => {
        const [a, b] = [instance(), instance()];
        await Bun.sleep(100);
        await a.ping();
        await b.ping();
        const room = await rooms.create(host, {});
        cleanup.push(
            `room:${room.code}`,
            `room:${room.code}:kicked`,
            `emote:cooldown:${room.code}:${host.id}`,
            `realtime:join-failures:${guest.id}`
        );
        const felix = await client(a.port, host);
        const rosa = await client(b.port, guest);
        felix.send({ type: "room.join", code: room.code });
        await felix.next("room.state");
        rosa.send({ type: "room.join", code: room.code });
        const joined = await felix.next("room.state");
        expect(joined?.room).toMatchObject({ seats: [{ ready: false }, { ready: false }] });
        rosa.send({ type: "room.ready", ready: true });
        const readied = await felix.next("room.state");
        expect(readied?.room).toMatchObject({ seats: [{ ready: false }, { ready: true }] });
        felix.send({ type: "game.emote", emote: "gg" });
        expect(await rosa.next("game.emote")).toEqual({ type: "game.emote", seat: 0, emote: "gg" });
        felix.send({ type: "game.emote", emote: "wow" });
        expect(await felix.next("error")).toMatchObject({ code: "RATE_LIMITED" });
        felix.send({ type: "room.removeSeat", seat: 1 });
        expect(await rosa.next("room.kicked")).toEqual({ type: "room.kicked", code: room.code });
        rosa.send({ type: "room.join", code: room.code });
        expect(await rosa.next("error")).toMatchObject({ code: "ROOM_UNAVAILABLE" });
        felix.socket.close();
        rosa.socket.close();
    });
    test("a lobby seat whose socket stays closed is freed after rooms.lobbyGraceSeconds", async () => {
        const gateway = instance(
            createConfigService({
                repository: {
                    loadGlobal: () => Promise.resolve(new Map([["rooms.lobbyGraceSeconds", 1]])),
                },
                logger,
            })
        );
        const room = await rooms.create(host, {});
        cleanup.push(`room:${room.code}`);
        const rosa = await client(gateway.port, guest);
        rosa.send({ type: "room.join", code: room.code });
        await rosa.next("room.state");
        rosa.socket.close();
        await Bun.sleep(500);
        expect((await rooms.get(room.code)).seats).toHaveLength(2);
        await Bun.sleep(1000);
        expect((await rooms.get(room.code)).seats).toHaveLength(1);
    });
    test("negotiates per-message deflate with clients that offer it", async () => {
        const gateway = instance();
        const felix = await client(gateway.port, host);
        expect(felix.socket.extensions).toContain("permessage-deflate");
        felix.send({ type: "ping" });
        expect(await felix.next("pong")).toEqual({ type: "pong" });
        felix.socket.close();
    });
});
describe("WebSocket abuse limits", () => {
    const tight = createConfigService({
        repository: {
            loadGlobal: () =>
                Promise.resolve(
                    new Map<string, unknown>([
                        ["realtime.messagesPerSecond", { rate: 1, burst: 3 }],
                        ["realtime.failedJoinsPerMinute", 2],
                    ])
                ),
        },
        logger,
    });
    const closeOf = (socket: WebSocket) =>
        new Promise<number>((resolve) => {
            socket.addEventListener("close", (e) => {
                resolve(e.code);
            });
        });
    test("a connection sending faster than its token bucket is closed with 1008", async () => {
        const gateway = instance(tight);
        const felix = await client(gateway.port, host);
        const closed = closeOf(felix.socket);
        for (let i = 0; i < 10; i++) felix.send({ type: "ping" });
        expect(await closed).toBe(1008);
        expect(felix.inbox.filter((m) => m.type === "pong").length).toBeLessThanOrEqual(3);
    });
    test("failed joins all look alike, then are refused past the per-minute cap", async () => {
        const gateway = instance(tight);
        const prober: Player = { ...guest, id: `it-prober-${run}` };
        cleanup.push(`realtime:join-failures:${prober.id}`);
        const rosa = await client(gateway.port, prober);
        rosa.send({ type: "room.join", code: "ZZZZZ2" });
        expect(await rosa.next("error")).toMatchObject({ code: "ROOM_UNAVAILABLE" });
        rosa.send({ type: "room.join", code: "ZZZZZ3" });
        expect(await rosa.next("error")).toMatchObject({ code: "ROOM_UNAVAILABLE" });
        const room = await rooms.create(host, {});
        cleanup.push(`room:${room.code}`);
        rosa.send({ type: "room.join", code: room.code });
        expect(await rosa.next("error")).toMatchObject({ code: "RATE_LIMITED" });
        rosa.socket.close();
    });
    test("signing out closes the player's sockets on every instance", async () => {
        const [a, b] = [instance(), instance()];
        await Bun.sleep(100);
        await b.ping();
        const felix = await client(b.port, host);
        const closed = closeOf(felix.socket);
        a.signOut(host.id);
        expect(await closed).toBe(4001);
    });
});
describe("Redis fan-out reconnects", () => {
    test("a dropped subscriber comes back subscribed and hears each message once", async () => {
        const pubsub = createRedis(env, logger);
        await pubsub.ping();
        const id: unknown = await pubsub.client.send("CLIENT", ["ID"]);
        const heard: unknown[] = [];
        const listening = createRedisFanout({
            publisher: redis.client,
            subscriber: pubsub.client,
            logger,
            channel,
        });
        await listening.subscribe((event) => heard.push(event));
        await redis.client.send("CLIENT", ["KILL", "ID", String(id)]);
        await Bun.sleep(1000);
        await listening.ping();
        const event = { kind: "message", code: "ITTEST", message: { type: "x" } };
        await redis.client.publish(channel, JSON.stringify({ from: "elsewhere", event }));
        await Bun.sleep(200);
        expect(heard).toHaveLength(1);
        await listening.close();
        pubsub.close();
    });
});
