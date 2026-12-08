import { memoryStore } from "./fakes";
import { describe, expect, test } from "bun:test";
import type { Room } from "@/modules/rooms/rooms.types";
import { createRoomRepository } from "@/modules/rooms/repository/rooms";
import type { LoggedEvent, MatchRecord } from "@/modules/game/game.types";
import { createMatchStateRepository } from "@/modules/game/repository/game";
import { createMemoryRoomArchive } from "@/modules/rooms/repository/rooms-archive";
import { createMemoryChatMessageRepository } from "@/modules/chat/repository/messages";
import { createDurableRoomRepository } from "@/modules/rooms/repository/rooms-durable";
import {
    clearLiveMatch,
    createDurableMatchStateRepository,
    createMemoryLiveMatchArchive,
} from "@/modules/game/repository/live-matches";

function sampleRoom(code = "AB12CD", version = 1): Room {
    return {
        version,
        code,
        hostId: "host-1",
        status: "lobby",
        settings: {
            maxPlayers: 4,
            timeLimit: "untilWin",
            turnSeconds: 60,
            responseSeconds: 25,
            teams: false,
            setsToWin: 3,
            cashToWin: 15,
            visibility: "private",
        },
        seats: [
            {
                seat: 0,
                kind: "human",
                playerId: "u1",
                name: "Ava",
                image: null,
                botLevel: null,
                ready: true,
            },
        ],
        matchId: null,
        createdAt: Date.now(),
    };
}

function sampleMatch(matchId: string, roomCode: string, version = 1): MatchRecord {
    return {
        version,
        matchId,
        roomCode,
        state: {
            phase: "playing",
            turn: { number: 1, seat: 0, playsLeft: 3 },
            result: null,
        } as unknown as MatchRecord["state"],
        seats: [
            {
                seat: 0,
                playerId: "u1",
                name: "Ava",
                image: null,
                isBot: false,
                botLevel: "normal",
                away: false,
                idleTurns: 0,
                connected: true,
            },
        ],
        settings: sampleRoom().settings,
        startedAt: Date.now(),
        clockEndsAt: null,
        timeUpDue: false,
        turnNumber: 1,
        turnEndsAt: Date.now() + 60_000,
        turnRemainingMs: null,
        promptEndsAt: null,
    };
}

describe("durable room restore", () => {
    test("writes through to the archive and hydrates after a Redis miss", async () => {
        const store = memoryStore();
        const redis = createRoomRepository(store);
        const archive = createMemoryRoomArchive();
        const durable = createDurableRoomRepository(redis, archive);
        const room = sampleRoom();
        expect(await durable.create(room)).toBe(true);
        await store.remove(`room:${room.code}`);
        expect(await redis.get(room.code)).toBeNull();
        const restored = await durable.get(room.code);
        expect(restored).toMatchObject({ code: room.code, hostId: room.hostId, version: 1 });
        expect(await redis.get(room.code)).toMatchObject({ code: room.code, version: 1 });
    });
});

describe("durable live match restore", () => {
    test("persists events, hydrates after wipe, and clears on finish", async () => {
        const store = memoryStore();
        const redis = createMatchStateRepository(store);
        const archive = createMemoryLiveMatchArchive();
        let hydrated = 0;
        const durable = createDurableMatchStateRepository(redis, archive, {
            onHydrated: () => {
                hydrated += 1;
                return Promise.resolve();
            },
        });
        const matchId = crypto.randomUUID();
        const record = sampleMatch(matchId, "AB12CD");
        const batch: LoggedEvent[] = [
            {
                at: Date.now(),
                event: { type: "turn.started", seat: 0 } as unknown as LoggedEvent["event"],
            },
        ];
        expect(await durable.create(record, batch)).toBe(true);
        await store.remove(`match:${matchId}`);
        await store.remove(`match:${matchId}:log`);
        expect(await redis.get(matchId)).toBeNull();
        const restored = await durable.get(matchId);
        expect(restored?.matchId).toBe(matchId);
        expect(hydrated).toBe(1);
        if (!restored) throw new Error("expected restored match");
        const log = await durable.log(restored);
        expect(log[0]?.event.type).toBe("turn.started");
        await clearLiveMatch(archive, matchId);
        await store.remove(`match:${matchId}`);
        await store.remove(`match:${matchId}:log`);
        expect(await durable.get(matchId)).toBeNull();
    });
});

describe("durable chat", () => {
    test("appends and returns recent messages in order", async () => {
        const messages = createMemoryChatMessageRepository();
        await messages.append({
            roomCode: "AB12CD",
            matchId: null,
            seat: 0,
            playerId: "u1",
            name: "Ava",
            text: "hi",
            at: new Date(Date.now() - 1000).toISOString(),
        });
        await messages.append({
            roomCode: "AB12CD",
            matchId: null,
            seat: 0,
            playerId: "u1",
            name: "Ava",
            text: "again",
            at: new Date().toISOString(),
        });
        expect((await messages.recent("AB12CD", 10)).map((m) => m.text)).toEqual(["hi", "again"]);
    });
});
