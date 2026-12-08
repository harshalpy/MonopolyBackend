import { eq } from "drizzle-orm";
import { withSystem } from "@/db/context";
import type { Database } from "@/db/client";
import { withTimeout } from "@/lib/with-timeout";
import { rooms as roomsTable } from "@/db/schema";
import type { Room } from "@/modules/rooms/rooms.types";

export interface RoomArchive {
    upsert: (room: Room) => Promise<void>;
    get: (code: string) => Promise<Room | null>;
    remove: (code: string) => Promise<void>;
    listLobby: (limit: number) => Promise<Room[]>;
}

function toRow(room: Room) {
    return {
        code: room.code,
        hostId: room.hostId,
        status: room.status,
        settings: room.settings,
        seats: room.seats,
        matchId: room.matchId,
        coinTable: room.coinTable ?? null,
        version: room.version,
        createdAt: new Date(room.createdAt),
        updatedAt: new Date(),
    };
}

function fromRow(row: typeof roomsTable.$inferSelect): Room {
    return {
        version: row.version,
        code: row.code,
        hostId: row.hostId,
        status: row.status as Room["status"],
        settings: row.settings,
        seats: row.seats,
        matchId: row.matchId,
        createdAt: row.createdAt.getTime(),
        ...(row.coinTable ? { coinTable: row.coinTable } : {}),
    };
}

export function createPostgresRoomArchive(db: Database): RoomArchive {
    return {
        async upsert(room) {
            await withTimeout(
                withSystem(db, "rooms.persist", async (tx) => {
                    await tx
                        .insert(roomsTable)
                        .values(toRow(room))
                        .onConflictDoUpdate({
                            target: roomsTable.code,
                            set: {
                                hostId: room.hostId,
                                status: room.status,
                                settings: room.settings,
                                seats: room.seats,
                                matchId: room.matchId,
                                coinTable: room.coinTable ?? null,
                                version: room.version,
                                updatedAt: new Date(),
                            },
                        });
                }),
                5000,
                "Room persist"
            );
        },
        async get(code) {
            const rows = await withTimeout(
                withSystem(db, "rooms.load", (tx) =>
                    tx.select().from(roomsTable).where(eq(roomsTable.code, code)).limit(1)
                ),
                5000,
                "Room load"
            );
            const row = rows[0];
            return row ? fromRow(row) : null;
        },
        async remove(code) {
            await withTimeout(
                withSystem(db, "rooms.remove", async (tx) => {
                    await tx.delete(roomsTable).where(eq(roomsTable.code, code));
                }),
                5000,
                "Room remove"
            );
        },
        async listLobby(limit) {
            const rows = await withTimeout(
                withSystem(db, "rooms.openPublic", (tx) =>
                    tx
                        .select()
                        .from(roomsTable)
                        .where(eq(roomsTable.status, "lobby"))
                        .orderBy(roomsTable.createdAt)
                        .limit(limit)
                ),
                5000,
                "Room public list"
            );
            return rows.map(fromRow);
        },
    };
}

export function createMemoryRoomArchive(): RoomArchive {
    const byCode = new Map<string, Room>();
    return {
        upsert(room) {
            byCode.set(room.code, structuredClone(room));
            return Promise.resolve();
        },
        get(code) {
            const room = byCode.get(code.toUpperCase()) ?? byCode.get(code);
            return Promise.resolve(room ? structuredClone(room) : null);
        },
        remove(code) {
            byCode.delete(code);
            byCode.delete(code.toUpperCase());
            return Promise.resolve();
        },
        listLobby(limit) {
            return Promise.resolve(
                [...byCode.values()]
                    .filter((room) => room.status === "lobby")
                    .sort((a, b) => a.createdAt - b.createdAt)
                    .slice(0, limit)
                    .map((room) => structuredClone(room))
            );
        },
    };
}
