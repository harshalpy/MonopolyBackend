import { inArray } from "drizzle-orm";
import { loadEnv } from "@/config/env";
import { testDatabases } from "../helpers";
import { createLogger } from "@/lib/logger";
import { createConfigService } from "@/modules/config/service/config";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createMatchesService } from "@/modules/matches/service/matches";
import { createMatchesRepository } from "@/modules/matches/repository/matches";
import { users, matches, matchEvents, matchPlayers, currencyLedger } from "@/db/schema";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const logger = createLogger(env);

const databases = testDatabases(env);

const owner = databases.owner.db;

const [felix, ada, outsider] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];

const matchIds: [string, string, string] = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
];

const base = Date.UTC(2099, 0, 1);

const service = createMatchesService({
    repository: createMatchesRepository(databases.app.db),
    config: createConfigService({
        repository: {
            loadGlobal: () =>
                Promise.resolve(new Map([["matches.pageSize", { default: 2, max: 50 }]])),
        },
        logger,
    }),
});

beforeAll(async () => {
    await owner
        .insert(users)
        .values([felix, ada, outsider].map((id) => ({ id, name: "P", email: `${id}@test.local` })));
    for (const [i, id] of matchIds.entries()) {
        const endedAt = new Date(base + i * 60000 + 30000);
        await owner.insert(matches).values({
            id,
            roomCode: "ITMH",
            reason: i === 2 ? "timeUp" : "goal",
            winnerSeats: [i === 1 ? 1 : 0],
            settings: { teams: false, visibility: i === 0 ? "public" : "private" },
            turns: 10 + i,
            startedAt: new Date(base + i * 60000),
            endedAt,
        });
        await owner.insert(matchPlayers).values([
            {
                matchId: id,
                endedAt,
                seat: 0,
                userId: felix,
                displayName: "Felix",
                isBot: false,
                won: i !== 1,
                netWorth: 20,
                completeSets: 3,
                bank: 15,
                steals: i,
            },
            {
                matchId: id,
                endedAt,
                seat: 1,
                userId: i === 2 ? null : ada,
                displayName: i === 2 ? "Bot" : "Ada",
                isBot: i === 2,
                won: i === 1,
                netWorth: 10,
                completeSets: 1,
                bank: 4,
                vetoes: 2,
            },
        ]);
    }
    await owner.insert(matchEvents).values(
        [
            { type: "cards.drawn", seat: 0, count: 2, cardIds: ["a", "b"] },
            { type: "cards.drawn", seat: 1, count: 2, cardIds: ["c", "d"] },
            { type: "turn.ended", seat: 0 },
        ].map((payload, seq) => ({
            matchId: matchIds[0],
            seq,
            type: payload.type,
            payload,
            at: new Date(base + seq),
        }))
    );
    await owner.insert(currencyLedger).values([
        { userId: felix, delta: -1000, reason: "coinTable.entry", referenceId: matchIds[2] },
        { userId: felix, delta: 2000, reason: "coinTable.win", referenceId: matchIds[2] },
    ]);
});
afterAll(async () => {
    await owner.delete(matches).where(inArray(matches.id, matchIds));
    await owner.delete(users).where(inArray(users.id, [felix, ada, outsider]));
    await databases.close();
});
describe("match history (PostgreSQL)", () => {
    test("pages a player's matches newest first and follows nextBefore", async () => {
        const first = await service.list(felix, {});
        expect(first.matches.map((m) => m.id)).toEqual([matchIds[2], matchIds[1]]);
        expect(first.nextBefore).not.toBeNull();
        expect(first.matches[0]).toMatchObject({
            kind: "coinTable",
            coinTable: { entry: 1000, net: 1000 },
            winReason: "timeUp",
            durationSeconds: 30,
            you: { seat: 0, won: true, place: 1 },
        });
        expect(first.matches[1]).toMatchObject({ kind: "privateRoom", coinTable: null });
        expect(first.matches[1]?.you).toEqual({ seat: 0, won: false, place: 2 });
        const second = await service.list(felix, { before: first.nextBefore ?? "" });
        expect(second.matches.map((m) => m.id)).toEqual([matchIds[0]]);
        expect(second.matches[0]?.kind).toBe("publicRoom");
        expect(second.nextBefore).toBeNull();
        expect((await service.list(ada, { limit: 50 })).matches).toHaveLength(2);
        expect((await service.list(outsider, {})).matches).toEqual([]);
    });
    test("pages through matches that ended at the same instant without skipping any", async () => {
        const repository = createMatchesRepository(databases.app.db);
        const tied = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
        const endedAt = new Date(base - 86400000);
        for (const id of tied) {
            await owner.insert(matches).values({
                id,
                roomCode: "ITTIE",
                reason: "goal",
                winnerSeats: [0],
                settings: {},
                turns: 1,
                startedAt: endedAt,
                endedAt,
            });
            await owner.insert(matchPlayers).values({
                matchId: id,
                endedAt,
                seat: 0,
                userId: outsider,
                displayName: "Out",
                isBot: false,
                won: true,
                netWorth: 1,
                completeSets: 0,
                bank: 0,
            });
        }
        try {
            const first = await repository.page(outsider, 2, null);
            const last = first.at(-1);
            const rest = last ? await repository.page(outsider, 2, last) : [];
            const seen = [...first, ...rest].map((m) => m.id);
            expect(seen).toEqual([...tied].sort().reverse());
        } finally {
            await owner.delete(matches).where(inArray(matches.id, tied));
        }
    });
    test("shows a match's per-seat stats only to the players in it", async () => {
        const match = await service.detail(ada, matchIds[1]);
        expect(match.you).toEqual({ seat: 1, won: true, place: 1 });
        expect(match.players[1]).toMatchObject({ vetoes: 2, bank: 4, playerId: ada });
        const error = await service.detail(outsider, matchIds[1]).catch((e: unknown) => e);
        expect(error).toMatchObject({ status: 404, code: "NOT_FOUND" });
    });
    test("replays events in order with the other seat's draws hidden", async () => {
        const events = await service.events(ada, matchIds[0]);
        expect(events.map((e) => e.seq)).toEqual([0, 1, 2]);
        expect(events[0]?.event).toEqual({
            type: "cards.drawn",
            seat: 0,
            count: 2,
            cardIds: [],
        });
        expect(events[1]?.event).toMatchObject({ cardIds: ["c", "d"] });
        const error = await service.events(outsider, matchIds[0]).catch((e: unknown) => e);
        expect(error).toMatchObject({ status: 404 });
    });
});
