import type { Room } from "@/modules/rooms/rooms.types";
import type { RoomRepository } from "@/modules/rooms/repository/rooms";
import type { RoomArchive } from "@/modules/rooms/repository/rooms-archive";

export function createDurableRoomRepository(
    redis: RoomRepository,
    archive: RoomArchive
): RoomRepository {
    async function hydrate(code: string): Promise<Room | null> {
        const room = await archive.get(code);
        if (!room) return null;
        await redis.create(room).catch(() => undefined);
        const cached = await redis.get(code);
        if (cached) return cached;
        await redis.save(room).catch(() => undefined);
        return (await redis.get(code)) ?? room;
    }

    return {
        async get(code) {
            const cached = await redis.get(code);
            if (cached) return cached;
            return hydrate(code.toUpperCase());
        },
        async create(room) {
            const ok = await redis.create(room);
            if (ok) await archive.upsert(room).catch(() => undefined);
            return ok;
        },
        async save(room) {
            const ok = await redis.save(room);
            if (ok) await archive.upsert(room).catch(() => undefined);
            return ok;
        },
        async remove(code) {
            await redis.remove(code);
            await archive.remove(code).catch(() => undefined);
        },
        async openPublic(limit) {
            const listed = await redis.openPublic(limit);
            if (listed.length > 0) return listed;
            const rows = await archive.listLobby(limit * 2);
            const open: Room[] = [];
            for (const room of rows) {
                if (
                    room.settings.visibility !== "public" ||
                    room.hostId === "" ||
                    room.seats.length >= room.settings.maxPlayers
                )
                    continue;
                await redis.create(room).catch(() => undefined);
                open.push(room);
                if (open.length >= limit) break;
            }
            return open;
        },
    };
}
