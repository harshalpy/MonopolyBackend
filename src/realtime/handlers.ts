import { AppError } from "@/lib/errors";
import type { ClientMessage } from "./protocol";
import type { Player } from "@/modules/players/player";
import type { ChatService } from "@/modules/chat/service/chat";
import type { GameService } from "@/modules/game/service/game";
import type { JoinGuard } from "@/realtime/service/join-guard";
import type { RoomService } from "@/modules/rooms/service/rooms";
import type { EmoteService } from "@/modules/emotes/service/emotes";
import type { VoiceService, VoiceSignalData } from "@/modules/voice/service/voice";

export interface Connection {
    player: Player;
    roomCode: string | null;
    send: (message: object) => void;
}

export interface HandlerDeps {
    rooms: RoomService;
    game: GameService;
    emotes: EmoteService;
    chat: ChatService;
    voice: VoiceService;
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
    const history = await deps.chat.history(room.code).catch(() => []);
    if (history.length > 0) connection.send({ type: "chat.history", messages: history });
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

async function sendChat(deps: HandlerDeps, connection: Connection, text: string) {
    const room = await deps.rooms.get(roomOf(connection));
    const message = await deps.chat.send(room, connection.player.id, connection.player.name, text);
    deps.broadcast(room.code, { type: "chat.message", ...message });
}

async function voiceJoin(deps: HandlerDeps, connection: Connection) {
    const room = await deps.rooms.get(roomOf(connection));
    const { peers } = await deps.voice.join(room, connection.player.id);
    deps.broadcast(room.code, { type: "voice.roster", peers });
}

async function voiceLeave(deps: HandlerDeps, connection: Connection) {
    const room = await deps.rooms.get(roomOf(connection));
    const peers = await deps.voice.leave(room, connection.player.id);
    deps.broadcast(room.code, {
        type: "voice.signal",
        fromPlayerId: connection.player.id,
        fromSeat: room.seats.find((s) => s.playerId === connection.player.id)?.seat ?? 0,
        toPlayerId: "*",
        data: { kind: "bye" },
    });
    deps.broadcast(room.code, { type: "voice.roster", peers });
}

async function voiceMute(deps: HandlerDeps, connection: Connection, muted: boolean) {
    const room = await deps.rooms.get(roomOf(connection));
    const peers = await deps.voice.mute(room, connection.player.id, muted);
    deps.broadcast(room.code, { type: "voice.roster", peers });
}

async function voiceSignal(
    deps: HandlerDeps,
    connection: Connection,
    toPlayerId: string,
    data: VoiceSignalData
) {
    const room = await deps.rooms.get(roomOf(connection));
    const signal = await deps.voice.signal(room, connection.player.id, toPlayerId, data);
    deps.broadcast(room.code, { type: "voice.signal", ...signal });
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
            await deps.voice.leave(await deps.rooms.get(code), player.id).catch(() => undefined);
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
            return;
        case "chat.send":
            await sendChat(deps, connection, message.text);
            return;
        case "voice.join":
            await voiceJoin(deps, connection);
            return;
        case "voice.leave":
            await voiceLeave(deps, connection);
            return;
        case "voice.mute":
            await voiceMute(deps, connection, message.muted);
            return;
        case "voice.signal":
            await voiceSignal(deps, connection, message.toPlayerId, message.data);
    }
}
