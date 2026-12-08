import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";
import type { JsonStore } from "@/redis/json-store";
import type { Room } from "@/modules/rooms/rooms.types";

const ROOM_TTL_SECONDS = 6 * 60 * 60;

const ttl = { ttlSeconds: ROOM_TTL_SECONDS };

const PUBLIC_KEY = "rooms:public";

const key = (code: string) => `room:${code}`;

export interface PublicRoomIndex {
    add: (code: string, createdAt: number) => Promise<void>;
    remove: (...codes: string[]) => Promise<void>;
    newest: (limit: number, now?: number) => Promise<string[]>;
}

export function createPublicRoomIndex(client: RedisClient): PublicRoomIndex {
    const ready = async () => {
        if (!client.connected) await client.connect();
    };
    return {
        async add(code, createdAt) {
            await ready();
            await withTimeout(
                client.send("ZADD", [PUBLIC_KEY, String(createdAt), code]),
                2000,
                "Public rooms add"
            );
        },
        async remove(...codes) {
            if (codes.length === 0) return;
            await ready();
            await withTimeout(
                client.send("ZREM", [PUBLIC_KEY, ...codes]),
                2000,
                "Public rooms remove"
            );
        },
        async newest(limit, now = Date.now()) {
            await ready();
            const staleBefore = now - ROOM_TTL_SECONDS * 1000;
            await withTimeout(
                client.send("ZREMRANGEBYSCORE", [PUBLIC_KEY, "-inf", `(${staleBefore}`]),
                2000,
                "Public rooms prune"
            );
            const codes: unknown = await withTimeout(
                client.send("ZRANGE", [PUBLIC_KEY, "0", String(limit - 1), "REV"]),
                2000,
                "Public rooms list"
            );
            return Array.isArray(codes) ? codes.map(String) : [];
        },
    };
}

const isOpenPublicRoom = (room: Room) =>
    room.settings.visibility === "public" &&
    room.status === "lobby" &&
    room.hostId !== "" &&
    room.seats.length < room.settings.maxPlayers;

export interface RoomRepository {
    get: (code: string) => Promise<Room | null>;
    create: (room: Room) => Promise<boolean>;
    save: (room: Room) => Promise<boolean>;
    remove: (code: string) => Promise<void>;
    openPublic: (limit: number) => Promise<Room[]>;
}

export function createRoomRepository(store: JsonStore, index?: PublicRoomIndex): RoomRepository {
    const sync = async (room: Room) => {
        if (!index) return;
        if (isOpenPublicRoom(room)) await index.add(room.code, room.createdAt);
        else await index.remove(room.code);
    };
    const written = async (room: Room, ok: boolean) => {
        if (ok) await sync(room);
        return ok;
    };
    return {
        get: (code) => store.get<Room>(key(code)),
        create: async (room) =>
            written(room, await store.compareAndSet(key(room.code), -1, room, ttl)),
        save: async (room) =>
            written(room, await store.compareAndSet(key(room.code), room.version - 1, room, ttl)),
        async remove(code) {
            await store.remove(key(code));
            await index?.remove(code);
        },
        async openPublic(limit) {
            if (!index) return [];
            const codes = await index.newest(limit * 2);
            const rooms = await Promise.all(codes.map((code) => store.get<Room>(key(code))));
            const open: Room[] = [];
            const stale: string[] = [];
            for (const [i, room] of rooms.entries()) {
                if (room && isOpenPublicRoom(room)) open.push(room);
                else stale.push(codes[i] ?? "");
            }
            await index.remove(...stale);
            return open.slice(0, limit);
        },
    };
}

export interface KickList {
    add: (code: string, playerId: string, ttlSeconds: number) => Promise<void>;
    has: (code: string, playerId: string) => Promise<boolean>;
}

export function createKickList(client: RedisClient): KickList {
    const kickedKey = (code: string) => `room:${code}:kicked`;
    const ready = async () => {
        if (!client.connected) await client.connect();
    };
    return {
        async add(code, playerId, ttlSeconds) {
            await ready();
            await withTimeout(
                client.send("SADD", [kickedKey(code), playerId]),
                2000,
                "Room kick add"
            );
            await withTimeout(client.expire(kickedKey(code), ttlSeconds), 2000, "Room kick TTL");
        },
        async has(code, playerId) {
            await ready();
            const member: unknown = await withTimeout(
                client.send("SISMEMBER", [kickedKey(code), playerId]),
                2000,
                "Room kick check"
            );
            return member === 1 || member === true;
        },
    };
}
