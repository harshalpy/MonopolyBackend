import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { memoryPubSub } from "./lobby-fakes";
import { describe, expect, test } from "bun:test";
import type { Player } from "@/modules/players/player";
import { createGameService } from "@/modules/game/service/game";
import { createRoomService } from "@/modules/rooms/service/rooms";
import { createRoomHub, type RoomSocket } from "@/realtime/room-hub";
import { createConfigService } from "@/modules/config/service/config";
import { createRoomRepository } from "@/modules/rooms/repository/rooms";
import { createRedisFanout, type FanoutEvent } from "@/realtime/fanout";
import { createMatchStateRepository } from "@/modules/game/repository/game";
import { configRows, memoryStore, memoryTimers, memoryHistory } from "./fakes";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const felix: Player = { id: "u1", name: "Felix", image: null, emailVerified: true };

const rosa: Player = { id: "u2", name: "Rosa", image: null, emailVerified: true };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function socketFor(player: Player) {
    const received: {
        type: string;
        [key: string]: unknown;
    }[] = [];
    const closed: number[] = [];
    const socket: RoomSocket = {
        data: { player, roomCode: null, send: (m) => received.push(m as never) },
        send: (text) => received.push(JSON.parse(text) as never),
        close: (code) => closed.push(code ?? 1000),
    };
    return { socket, received, closed };
}

describe("Redis fan-out", () => {
    test("delivers to other instances only, once per message", async () => {
        const bus = memoryPubSub();
        const fanout = (id: string) =>
            createRedisFanout({
                publisher: bus.publisher,
                subscriber: bus.subscriber(),
                logger,
                instanceId: id,
            });
        const [a, b] = [fanout("a"), fanout("b")];
        const heard = { a: [] as FanoutEvent[], b: [] as FanoutEvent[] };
        await a.subscribe((e) => heard.a.push(e));
        await b.subscribe((e) => heard.b.push(e));
        const event: FanoutEvent = { kind: "kick", code: "ABCDEF", playerId: "u2" };
        a.publish(event);
        await flush();
        expect(heard).toEqual({ a: [], b: [event] });
    });
    test("resubscribes after a reconnect without delivering twice", async () => {
        const bus = memoryPubSub();
        const sub = bus.subscriber();
        const a = createRedisFanout({ publisher: bus.publisher, subscriber: sub, logger });
        const b = createRedisFanout({
            publisher: bus.publisher,
            subscriber: bus.subscriber(),
            logger,
        });
        const heard: FanoutEvent[] = [];
        await a.subscribe((e) => heard.push(e));
        sub.drop();
        await flush();
        expect(sub.listeners).toHaveLength(1);
        b.publish({ kind: "message", code: "ABCDEF", message: { type: "x" } });
        await flush();
        expect(heard).toHaveLength(1);
    });
    test("health pings retry a subscription that failed, and fail once closed", async () => {
        const bus = memoryPubSub();
        const sub = bus.subscriber();
        sub.failNextSubscribe = true;
        const fanout = createRedisFanout({ publisher: bus.publisher, subscriber: sub, logger });
        const error = await fanout.subscribe(() => undefined).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(Error);
        await fanout.ping();
        expect(sub.subscribed).toBe(true);
        await fanout.close();
        expect(await fanout.ping().catch((e: unknown) => e)).toBeInstanceOf(Error);
        expect(sub.subscribed).toBe(false);
    });
});
describe("room hub across two instances", () => {
    function cluster() {
        const bus = memoryPubSub();
        const store = memoryStore();
        const config = createConfigService({
            repository: configRows({ "bots.thinkMs": { min: 0, max: 0 } }),
            logger,
        });
        const rooms = createRoomService({ repository: createRoomRepository(store), config });
        const instance = () => {
            const game = createGameService({
                matches: createMatchStateRepository(store),
                timers: memoryTimers(),
                history: memoryHistory(),
                config,
                logger,
                onFinished: () => Promise.resolve(),
            });
            const fanout = createRedisFanout({
                publisher: bus.publisher,
                subscriber: bus.subscriber(),
                logger,
            });
            return { game, hub: createRoomHub({ rooms, game, logger, fanout }) };
        };
        return { rooms, a: instance(), b: instance() };
    }

    test("signing out closes the player's sockets on every instance, and only theirs", async () => {
        const { a, b } = cluster();
        const [phone, laptop, other] = [socketFor(felix), socketFor(felix), socketFor(rosa)];
        a.hub.attach(phone.socket);
        b.hub.attach(laptop.socket);
        b.hub.attach(other.socket);
        await flush();
        a.hub.signOut(felix.id);
        await flush();
        expect([phone.closed, laptop.closed, other.closed]).toEqual([[4001], [4001], []]);
    });
    test("room state, messages, and match updates reach sockets on the other instance", async () => {
        const { rooms, a, b } = cluster();
        const room = await rooms.create(felix, {});
        await rooms.join(room.code, rosa);
        const host = socketFor(felix);
        const guest = socketFor(rosa);
        a.hub.attach(host.socket);
        a.hub.join(host.socket.data, room.code);
        b.hub.attach(guest.socket);
        b.hub.join(guest.socket.data, room.code);
        await flush();
        await a.hub.broadcastRoom(room.code);
        a.hub.broadcast(room.code, { type: "game.emote", seat: 0, emote: "gg" });
        await flush();
        expect(guest.received.map((m) => m.type)).toEqual(["room.state", "game.emote"]);
        expect(host.received.map((m) => m.type)).toEqual(["room.state", "game.emote"]);
        const playing = await rooms.setStatus(room.code, "playing", "m1");
        await a.game.start(playing, "m1");
        await flush();
        const state = guest.received.find((m) => m.type === "game.state");
        expect(state).toMatchObject({ matchId: "m1" });
        expect(guest.received.filter((m) => m.type === "game.state")).toHaveLength(1);
    });
    test("a kick on one instance drops the player's socket on the other", async () => {
        const { rooms, a, b } = cluster();
        const room = await rooms.create(felix, {});
        const guest = socketFor(rosa);
        b.hub.attach(guest.socket);
        b.hub.join(guest.socket.data, room.code);
        await flush();
        a.hub.kickPlayer(room.code, rosa.id);
        await flush();
        expect(guest.received).toEqual([{ type: "room.kicked", code: room.code }]);
        expect(guest.socket.data.roomCode).toBeNull();
        expect(b.hub.socketsOf(room.code).size).toBe(0);
    });
    test("without fan-out, one instance still delivers to its own sockets", async () => {
        const store = memoryStore();
        const config = createConfigService({ repository: configRows(), logger });
        const rooms = createRoomService({ repository: createRoomRepository(store), config });
        const hub = createRoomHub({ rooms, game: { subscribe: () => new Set() }, logger });
        const room = await rooms.create(felix, {});
        const host = socketFor(felix);
        hub.attach(host.socket);
        hub.join(host.socket.data, room.code);
        await hub.broadcastRoom(room.code);
        hub.kickPlayer(room.code, felix.id);
        expect(host.received.map((m) => m.type)).toEqual(["room.state", "room.kicked"]);
        await hub.ping();
    });
});
