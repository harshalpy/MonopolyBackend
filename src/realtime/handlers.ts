import { AppError } from "@/lib/errors";
import type { ClientMessage } from "./protocol";
import type { Player } from "@/modules/players/player";
import type { GameService } from "@/modules/game/service/game";
import type { JoinGuard } from "@/realtime/service/join-guard";
import type { RoomService } from "@/modules/rooms/service/rooms";
import type { EmoteService } from "@/modules/emotes/service/emotes";

export interface Connection {
    player: Player;
    roomCode: string | null;
    send: (message: object) => void;
}

export interface HandlerDeps {
    rooms: RoomService;
    game: GameService;
    emotes: EmoteService;
    joinGuard: Pick<JoinGuard, "join">;
    joinRoom: (connection: Connection, code: string) => void;
    leaveRoom: (connection: Connection) => void;
    broadcastRoom: (code: string) => Promise<void>;
    broadcast: (code: string, message: object) => void;
    kickPlayer: (code: string, playerId: string) => void;
}

type RoomMessage = Extract<
    ClientMessage,
    {
        type: `room.${string}`;
    }
>;

const isRoomMessage = (message: ClientMessage): message is RoomMessage =>
    message.type.startsWith("room.");

function roomOf(connection: Connection) {
    if (!connection.roomCode) throw new AppError(409, "CONFLICT", "Join a room first");
    return connection.roomCode;
}

async function startMatch(deps: HandlerDeps, connection: Connection) {
    const room = await deps.rooms.get(roomOf(connection));
    await deps.rooms.assertCanStart(room, connection.player.id);
    const matchId = crypto.randomUUID();
    const playing = await deps.rooms.begin(room, matchId);
    await deps.game.start(playing, matchId);
}

async function playIntent(
    deps: HandlerDeps,
    connection: Connection,
    message: Extract<
        ClientMessage,
        {
            type: "intent";
        }
    >
) {
    const room = await deps.rooms.get(roomOf(connection));
    if (room.status !== "playing" || !room.matchId)
        throw new AppError(409, "CONFLICT", "No match is running");
    const error = await deps.game.submit(room.matchId, connection.player.id, message.intent);
    if (error) connection.send({ type: "error", code: error.code, message: error.message });
}

async function joinRoom(deps: HandlerDeps, connection: Connection, code: string) {
    const { player } = connection;
    const room = await deps.joinGuard.join(player.id, () => deps.rooms.join(code, player));
    deps.joinRoom(connection, room.code);
    await deps.broadcastRoom(room.code);
    if (!room.matchId) return;
    await deps.game.refreshSeat(room.matchId, player).catch(() => undefined);
    await deps.game.setConnected(room.matchId, player.id, true).catch(() => undefined);
    const snapshot = await deps.game.snapshotFor(room.matchId, player.id).catch(() => null);
    if (snapshot) connection.send(snapshot);
}

async function comeBack(deps: HandlerDeps, connection: Connection) {
    const room = await deps.rooms.get(roomOf(connection));
    if (room.matchId) await deps.game.setBack(room.matchId, connection.player.id);
}

async function sendEmote(deps: HandlerDeps, connection: Connection, emote: string) {
    const room = await deps.rooms.get(roomOf(connection));
    const shown = await deps.emotes.send(room, connection.player.id, emote);
    deps.broadcast(room.code, { type: "game.emote", ...shown });
}

async function removeSeat(deps: HandlerDeps, connection: Connection, seat: number) {
    const code = roomOf(connection);
    const { kicked } = await deps.rooms.removeSeat(code, connection.player.id, seat);
    if (kicked) deps.kickPlayer(code, kicked);
}

async function handleRoomMessage(deps: HandlerDeps, connection: Connection, message: RoomMessage) {
    const { player } = connection;
    if (message.type === "room.join") return joinRoom(deps, connection, message.code);
    const code = roomOf(connection);
    switch (message.type) {
        case "room.leave":
            await deps.rooms.leave(code, player.id);
            deps.leaveRoom(connection);
            break;
        case "room.addBot":
            await deps.rooms.addBot(code, player.id, message.level);
            break;
        case "room.removeSeat":
            await removeSeat(deps, connection, message.seat);
            break;
        case "room.moveSeat":
            await deps.rooms.moveSeat(code, player.id, message);
            break;
        case "room.settings":
            await deps.rooms.updateSettings(code, player.id, message.settings);
            break;
        case "room.ready":
            await deps.rooms.setReady(code, player.id, message.ready);
            break;
        case "room.start":
            await startMatch(deps, connection);
            break;
    }
    await deps.broadcastRoom(code);
}

export async function handleMessage(
    deps: HandlerDeps,
    connection: Connection,
    message: ClientMessage
) {
    if (isRoomMessage(message)) return handleRoomMessage(deps, connection, message);
    switch (message.type) {
        case "ping":
            connection.send({ type: "pong" });
            return;
        case "intent":
            await playIntent(deps, connection, message);
            return;
        case "back":
            await comeBack(deps, connection);
            return;
        case "game.emote":
            await sendEmote(deps, connection, message.emote);
    }
}
