import { AppError } from "@/lib/errors";
import { BOT_CAST } from "@/modules/players/bot-cast";
import type { Player } from "@/modules/players/player";
import type { BotLevelId } from "@/modules/config/config.registry";
import type { ConfigService } from "@/modules/config/service/config";
import type { KickList, RoomRepository } from "@/modules/rooms/repository/rooms";
import { requireChoice, createRoomSettings } from "@/modules/rooms/rooms.settings";
import { resetReady, publicSummary, assertStartable } from "@/modules/rooms/rooms.lobby";
import type { Room, Seat, CoinTableStake, RoomSettingsInput } from "@/modules/rooms/rooms.types";
import {
    renumber,
    TEAM_SIZE,
    syncTeams,
    teamCount,
    randomCode,
    interleaveTeams,
} from "@/modules/rooms/rooms.seats";

const roomNotFound = () => new AppError(404, "ROOM_NOT_FOUND", "That room code doesn't exist");

interface Deps {
    repository: RoomRepository;
    config: ConfigService;
    kicks?: KickList;
    now?: () => number;
}

export function createRoomService({ repository, config, kicks, now = Date.now }: Deps) {
    const { options, validSettings } = createRoomSettings(config);

    async function get(code: string) {
        const room = await repository.get(code.toUpperCase());
        if (!room) throw roomNotFound();
        return room;
    }

    async function update(code: string, change: (room: Room) => Room | Promise<Room>) {
        for (let attempt = 0; attempt < 5; attempt++) {
            const current = await get(code);
            const next = {
                ...(await change(structuredClone(current))),
                version: current.version + 1,
            };
            if (await repository.save(next)) return next;
        }
        throw AppError.conflict("The room changed too quickly; try again");
    }

    function requireHost(room: Room, playerId: string) {
        if (room.hostId !== playerId) throw AppError.forbidden("Only the host can do that");
        if (room.status !== "lobby")
            throw new AppError(409, "ROOM_STARTED", "The match has already started");
    }

    async function create(host: Player, input: RoomSettingsInput) {
        const settings = await validSettings(input);
        for (let attempt = 0; attempt < 5; attempt++) {
            const room: Room = {
                version: 1,
                code: randomCode(),
                hostId: host.id,
                status: "lobby",
                settings,
                seats: [
                    {
                        seat: 0,
                        kind: "human",
                        playerId: host.id,
                        name: host.name,
                        image: host.image,
                        botLevel: null,
                        ready: false,
                    },
                ],
                matchId: null,
                createdAt: now(),
            };
            syncTeams(room);
            if (await repository.create(room)) return room;
        }
        throw AppError.conflict("Couldn't reserve a room code; try again");
    }

    async function createTable(
        players: Pick<Player, "id" | "name" | "image">[],
        input: RoomSettingsInput,
        coinTable: CoinTableStake
    ) {
        const host = players[0];
        if (!host) throw AppError.conflict("A table needs players");
        const settings = await validSettings({ ...input, visibility: "private" });
        for (let attempt = 0; attempt < 5; attempt++) {
            const room: Room = {
                version: 1,
                code: randomCode(),
                hostId: host.id,
                status: "lobby",
                settings,
                seats: players.map((player, seat) => ({
                    seat,
                    kind: "human",
                    playerId: player.id,
                    name: player.name,
                    image: player.image,
                    botLevel: null,
                    ready: true,
                })),
                matchId: null,
                createdAt: now(),
                coinTable,
            };
            syncTeams(room);
            if (await repository.create(room)) return room;
        }
        throw AppError.conflict("Couldn't reserve a room code; try again");
    }

    async function join(code: string, player: Player) {
        if (await kicks?.has(code.toUpperCase(), player.id))
            throw new AppError(403, "ROOM_KICKED", "The host removed you from this room");
        return update(code, (room) => {
            const seated = room.seats.find((s) => s.playerId === player.id);
            if (seated) {
                seated.name = player.name;
                seated.image = player.image;
                return room;
            }
            if (room.status !== "lobby")
                throw new AppError(409, "ROOM_STARTED", "The match has already started");
            if (room.seats.length >= room.settings.maxPlayers)
                throw new AppError(409, "ROOM_FULL", "This room is full");
            room.seats.push({
                seat: room.seats.length,
                kind: "human",
                playerId: player.id,
                name: player.name,
                image: player.image,
                botLevel: null,
                ready: false,
            });
            return syncTeams(room);
        });
    }

    async function leave(code: string, playerId: string) {
        const room = await update(code, (current) => {
            if (current.status !== "lobby") return current;
            current.seats = renumber(current.seats.filter((s) => s.playerId !== playerId));
            if (current.hostId === playerId) {
                current.hostId = current.seats.find((s) => s.kind === "human")?.playerId ?? "";
            }
            return syncTeams(current);
        });
        if (room.status === "lobby" && !room.seats.some((s) => s.kind === "human"))
            await repository.remove(room.code);
        return room;
    }

    const addBot = (code: string, playerId: string, level: BotLevelId) =>
        update(code, async (room) => {
            requireHost(room, playerId);
            requireChoice(level, (await options()).botLevels.options, "level");
            if (room.seats.length >= room.settings.maxPlayers)
                throw new AppError(409, "ROOM_FULL", "This room is full");
            const bot = BOT_CAST[room.seats.length % BOT_CAST.length] ?? BOT_CAST[0];
            room.seats.push({
                seat: room.seats.length,
                kind: "bot",
                playerId: null,
                name: `${bot.name} (bot)`,
                image: bot.image,
                botLevel: level,
                ready: true,
            });
            return syncTeams(room);
        });

    async function removeSeat(code: string, playerId: string, seat: number) {
        const before = await get(code);
        requireHost(before, playerId);
        const target = before.seats[seat];
        if (!target || target.playerId === playerId)
            throw AppError.forbidden("Pick another seat to remove");
        const kicked = target.kind === "human" ? target.playerId : null;
        if (kicked)
            await kicks?.add(before.code, kicked, await config.get("rooms.kickBlockSeconds"));
        const room = await update(code, (next) => {
            requireHost(next, playerId);
            const gone = (s: Seat) => (kicked ? s.playerId === kicked : s.seat === seat);
            next.seats = renumber(next.seats.filter((s) => !gone(s)));
            return syncTeams(next);
        });
        return { room, kicked };
    }

    const setReady = (code: string, playerId: string, ready: boolean) =>
        update(code, (room) => {
            if (room.status !== "lobby")
                throw new AppError(409, "ROOM_STARTED", "The match has already started");
            const seat = room.seats.find((s) => s.playerId === playerId);
            if (!seat) throw AppError.forbidden("Take a seat first");
            seat.ready = ready;
            return room;
        });

    async function assertCanStart(room: Room, playerId: string) {
        requireHost(room, playerId);
        const opts = await options();
        assertStartable(room, {
            minPlayers: opts.playerCounts.min,
            requireReady: opts.requireReady,
        });
    }

    const begin = (checked: Room, matchId: string) =>
        update(checked.code, (room) => {
            if (room.version !== checked.version)
                throw AppError.conflict("The lobby changed; try starting again");
            return { ...room, status: "playing", matchId, seats: interleaveTeams(room.seats) };
        });
    const moveSeat = (
        code: string,
        playerId: string,
        move: {
            seat: number;
            team: 0 | 1;
            swapWith?: number | undefined;
        }
    ) =>
        update(code, (room) => {
            requireHost(room, playerId);
            if (!room.settings.teams)
                throw new AppError(400, "VALIDATION_ERROR", "Turn on Teams 2v2 first");
            const mover = room.seats[move.seat];
            if (!mover) throw new AppError(400, "VALIDATION_ERROR", "Pick a seated player");
            if (mover.team === move.team) return room;
            if (move.swapWith !== undefined) {
                const other = room.seats[move.swapWith];
                if (other?.team !== move.team)
                    throw new AppError(400, "VALIDATION_ERROR", "Swap with a player on that team");
                other.team = mover.team ?? (move.team === 0 ? 1 : 0);
            } else if (teamCount(room.seats, move.team) >= TEAM_SIZE) {
                throw AppError.conflict("That team is full; pick a player to swap with");
            }
            mover.team = move.team;
            return room;
        });
    const updateSettings = (code: string, playerId: string, input: RoomSettingsInput) =>
        update(code, async (room) => {
            requireHost(room, playerId);
            const before = JSON.stringify(room.settings);
            room.settings = await validSettings(input, room.settings);
            if (JSON.stringify(room.settings) !== before) resetReady(room);
            if (room.seats.length > room.settings.maxPlayers) {
                throw new AppError(
                    400,
                    "VALIDATION_ERROR",
                    "Remove seats before shrinking the room"
                );
            }
            return syncTeams(room);
        });
    const setStatus = (code: string, status: Room["status"], matchId: string | null) =>
        update(code, (room) => {
            if (status === "lobby") resetReady(room);
            return {
                ...room,
                status,
                matchId,
                seats: status === "playing" ? interleaveTeams(room.seats) : room.seats,
            };
        });
    const listPublic = async () =>
        (await repository.openPublic(await config.get("rooms.publicListSize"))).map(publicSummary);

    async function view(code: string, viewerId: string | null) {
        const room = await get(code);
        const seated = viewerId !== null && room.seats.some((s) => s.playerId === viewerId);
        return { room: seated ? room : null, summary: publicSummary(room) };
    }

    return {
        options,
        listPublic,
        create,
        createTable,
        get,
        view,
        join,
        leave,
        addBot,
        removeSeat,
        moveSeat,
        updateSettings,
        setReady,
        setStatus,
        assertCanStart,
        begin,
    };
}

export type RoomService = ReturnType<typeof createRoomService>;
