import type { Logger } from "@/lib/logger";
import type { Connection } from "./handlers";
import type { Fanout, FanoutEvent } from "./fanout";
import { payloadFor } from "@/modules/game/game.rules";
import type { MatchRecord } from "@/modules/game/game.types";
import type { GameService } from "@/modules/game/service/game";
import type { RoomService } from "@/modules/rooms/service/rooms";

export interface RoomSocket {
    data: Connection;
    send: (text: string, compress?: boolean) => unknown;
    close: (code?: number, reason?: string) => unknown;
}

const SIGNED_OUT_CLOSE = 4001;

interface Deps {
    rooms: Pick<RoomService, "get">;
    game: Pick<GameService, "subscribe">;
    logger: Logger;
    fanout?: Fanout | undefined;
}

function forViewers({ log: _log, tracker: _tracker, ...record }: MatchRecord): MatchRecord {
    return record;
}

export function createRoomHub(deps: Deps) {
    const rooms = new Map<string, Set<RoomSocket>>();
    const socketOf = new Map<Connection, RoomSocket>();
    const NONE: ReadonlySet<RoomSocket> = new Set();
    const socketsOf = (code: string): ReadonlySet<RoomSocket> => rooms.get(code) ?? NONE;

    function leave(connection: Connection) {
        const socket = socketOf.get(connection);
        const members = connection.roomCode ? rooms.get(connection.roomCode) : undefined;
        if (members && socket) {
            members.delete(socket);
            if (members.size === 0 && connection.roomCode) rooms.delete(connection.roomCode);
        }
        connection.roomCode = null;
    }

    function join(connection: Connection, code: string) {
        leave(connection);
        connection.roomCode = code;
        const socket = socketOf.get(connection);
        if (!socket) return;
        const members = rooms.get(code) ?? new Set<RoomSocket>();
        members.add(socket);
        rooms.set(code, members);
    }

    function sendAll(code: string, message: object) {
        const text = JSON.stringify(message);
        for (const socket of socketsOf(code)) socket.send(text, true);
    }

    function sendGame(
        event: Extract<
            FanoutEvent,
            {
                kind: "game";
            }
        >
    ) {
        const { record, events, moments } = event;
        for (const socket of socketsOf(event.code)) {
            const seat = record.seats.find((s) => s.playerId === socket.data.player.id);
            if (!seat) continue;
            socket.send(JSON.stringify(payloadFor(record, seat.seat, events, moments)), true);
        }
    }

    function dropPlayer(code: string, playerId: string) {
        for (const socket of [...socketsOf(code)]) {
            if (socket.data.player.id !== playerId) continue;
            socket.data.send({ type: "room.kicked", code });
            leave(socket.data);
        }
    }

    function closePlayer(playerId: string) {
        for (const socket of [...socketOf.values()])
            if (socket.data.player.id === playerId) socket.close(SIGNED_OUT_CLOSE, "Signed out");
    }

    function deliver(event: FanoutEvent) {
        switch (event.kind) {
            case "signedOut":
                closePlayer(event.playerId);
                return;
            case "room":
                sendAll(event.code, { type: "room.state", room: event.room });
                return;
            case "game":
                sendGame(event);
                return;
            case "message":
                sendAll(event.code, event.message);
                return;
            case "kick":
                dropPlayer(event.code, event.playerId);
        }
    }

    function emit(event: FanoutEvent) {
        deliver(event);
        deps.fanout?.publish(event);
    }

    async function broadcastRoom(code: string) {
        if (!deps.fanout && socketsOf(code).size === 0) return;
        const room = await deps.rooms.get(code).catch(() => null);
        emit({ kind: "room", code, room });
    }

    deps.game.subscribe((record, events, moments) => {
        emit({ kind: "game", code: record.roomCode, record: forViewers(record), events, moments });
    });
    deps.fanout?.subscribe(deliver).catch((error: unknown) => {
        const message = error instanceof Error ? error.message : "unknown error";
        deps.logger.error({ err: { message } }, "Fan-out subscribe failed; health pings retry");
    });
    return {
        socketsOf,
        attach: (socket: RoomSocket) => void socketOf.set(socket.data, socket),
        detach(socket: RoomSocket) {
            leave(socket.data);
            socketOf.delete(socket.data);
        },
        join,
        leave,
        broadcastRoom,
        broadcast: (code: string, message: object) => {
            emit({ kind: "message", code, message });
        },
        kickPlayer: (code: string, playerId: string) => {
            emit({ kind: "kick", code, playerId });
        },
        signOut: (playerId: string) => {
            emit({ kind: "signedOut", playerId });
        },
        ping: async () => deps.fanout?.ping(),
        close: async () => deps.fanout?.close(),
    };
}
