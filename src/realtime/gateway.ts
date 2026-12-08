import type { Fanout } from "./fanout";
import { AppError } from "@/lib/errors";
import { createRoomHub } from "./room-hub";
import type { Logger } from "@/lib/logger";
import { clientMessageSchema } from "./protocol";
import type { Server, ServerWebSocket } from "bun";
import { loggableError } from "@/lib/loggable-error";
import type { ConfigService } from "@/modules/config/service/config";
import { take, createBucket, type TokenBucket } from "./token-bucket";
import type { TicketRepository } from "@/realtime/repository/tickets";
import { handleMessage, type Connection, type HandlerDeps } from "./handlers";

interface SocketData extends Connection {
    bucket: TokenBucket;
    queued: number;
    maxQueued: number;
}

type Socket = ServerWebSocket<SocketData>;

const POLICY_VIOLATION = 1008;

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

interface GatewayDeps extends Omit<
    HandlerDeps,
    "joinRoom" | "leaveRoom" | "broadcastRoom" | "broadcast" | "kickPlayer"
> {
    tickets: TicketRepository;
    logger: Logger;
    config: Pick<ConfigService, "get">;
    allowedOrigins: readonly string[];
    host: string;
    port: number;
    fanout?: Fanout;
}

export function startGateway(deps: GatewayDeps) {
    const hub = createRoomHub({
        rooms: deps.rooms,
        game: deps.game,
        logger: deps.logger,
        fanout: deps.fanout,
    });
    let stopped = false;

    async function leaveLobbyLater(code: string, playerId: string) {
        const graceSeconds = await deps.config.get("rooms.lobbyGraceSeconds");
        const timer = setTimeout(() => {
            const back = [...hub.socketsOf(code)].some((s) => s.data.player.id === playerId);
            if (back) return;
            void deps.rooms
                .leave(code, playerId)
                .then(() => hub.broadcastRoom(code))
                .catch(() => undefined);
        }, graceSeconds * 1000);
        timer.unref();
    }

    const queues = new WeakMap<Connection, Promise<void>>();

    async function connectionFor(player: Connection["player"]): Promise<SocketData> {
        const [rate, maxQueued] = await Promise.all([
            deps.config.get("realtime.messagesPerSecond"),
            deps.config.get("realtime.maxQueuedMessages"),
        ]);
        return {
            player,
            roomCode: null,
            send: () => undefined,
            bucket: createBucket(rate, Date.now()),
            queued: 0,
            maxQueued,
        };
    }

    function enqueue(socket: Socket, raw: string) {
        const data = socket.data;
        if (!take(data.bucket, Date.now())) {
            socket.close(POLICY_VIOLATION, "Too many messages");
            return;
        }
        if (data.queued >= data.maxQueued) {
            socket.close(POLICY_VIOLATION, "Too many messages waiting");
            return;
        }
        data.queued++;
        const run = () =>
            processMessage(socket, raw).finally(() => {
                data.queued--;
            });
        const queued = (queues.get(data) ?? Promise.resolve()).then(run, run);
        queues.set(data, queued);
    }

    async function processMessage(socket: Socket, raw: string) {
        const parsed = clientMessageSchema.safeParse(parseJson(raw));
        if (!parsed.success) {
            socket.data.send({
                type: "error",
                code: "VALIDATION_ERROR",
                message: "That message isn't valid",
            });
            return;
        }
        try {
            await handleMessage(handlerDeps, socket.data, parsed.data);
        } catch (error) {
            const known = error instanceof AppError;
            if (!known) deps.logger.error({ err: loggableError(error) }, "Socket message failed");
            socket.data.send({
                type: "error",
                code: known ? error.code : "INTERNAL_ERROR",
                message: known ? error.message : "Something went wrong",
            });
        }
    }

    const handlerDeps: HandlerDeps = {
        rooms: deps.rooms,
        game: deps.game,
        emotes: deps.emotes,
        chat: deps.chat,
        voice: deps.voice,
        joinGuard: deps.joinGuard,
        broadcastRoom: hub.broadcastRoom,
        broadcast: hub.broadcast,
        kickPlayer: hub.kickPlayer,
        leaveRoom: hub.leave,
        joinRoom: hub.join,
    };
    const server: Server<SocketData> = Bun.serve<SocketData>({
        hostname: deps.host,
        port: deps.port,
        async fetch(req, srv) {
            const url = new URL(req.url);
            if (url.pathname !== "/ws") return new Response("Not found", { status: 404 });
            const origin = req.headers.get("origin");
            if (origin && !deps.allowedOrigins.includes(origin))
                return new Response("Forbidden", { status: 403 });
            const player = await deps.tickets.redeem(url.searchParams.get("ticket") ?? "");
            if (!player) return new Response("Unauthorized", { status: 401 });
            const connection = await connectionFor(player);
            return srv.upgrade(req, { data: connection })
                ? undefined
                : new Response("Upgrade failed", { status: 400 });
        },
        websocket: {
            maxPayloadLength: 16 * 1024,
            idleTimeout: 120,
            perMessageDeflate: true,
            open(socket) {
                socket.data.send = (message) => socket.send(JSON.stringify(message), true);
                hub.attach(socket);
            },
            message(socket, raw) {
                enqueue(socket, String(raw));
            },
            close(socket) {
                const { roomCode, player } = socket.data;
                hub.detach(socket);
                if (!roomCode) return;
                void deps.rooms
                    .get(roomCode)
                    .then((room) => {
                        if (room.matchId && room.status === "playing")
                            return deps.game.setConnected(room.matchId, player.id, false);
                        if (room.status === "lobby") return leaveLobbyLater(roomCode, player.id);
                        return undefined;
                    })
                    .catch(() => undefined);
            },
        },
    });
    deps.logger.info({ host: deps.host, port: server.port }, "WebSocket gateway listening");
    return {
        port: server.port,
        async stop() {
            stopped = true;
            await hub.close();
            await server.stop(true);
        },
        async ping() {
            if (stopped) throw new Error("WebSocket gateway is stopped");
            await hub.ping();
        },
        broadcastRoom: hub.broadcastRoom,
        signOut: hub.signOut,
    };
}
