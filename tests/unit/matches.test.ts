import { z } from "zod";
import request from "supertest";
import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { baseEnvVars, buildTestApp } from "../helpers";
import type { Player } from "@/modules/players/player";
import { createConfigService } from "@/modules/config/service/config";
import { createMatchesService } from "@/modules/matches/service/matches";
import type {
    EventRow,
    MatchRow,
    PlayerRow,
    MatchesRepository,
} from "@/modules/matches/repository/matches";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const idsOf = (body: unknown) =>
    z
        .object({ matches: z.array(z.object({ id: z.string() })) })
        .parse(body)
        .matches.map((m) => m.id);

const felix: Player = {
    id: "11111111-1111-4111-8111-111111111111",
    name: "Felix",
    image: null,
    emailVerified: true,
};

const ada = "22222222-2222-4222-8222-222222222222";

const seat = (
    over: Partial<PlayerRow> & {
        seat: number;
    }
): PlayerRow => ({
    userId: null,
    displayName: `Seat ${over.seat}`,
    isBot: false,
    won: false,
    netWorth: 0,
    completeSets: 0,
    bank: 0,
    steals: 0,
    vetoes: 0,
    collected: 0,
    ...over,
});

function matchRow(n: number, over: Partial<MatchRow> = {}): MatchRow {
    const id = `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    return {
        id,
        roomCode: "ABCD",
        reason: "goal",
        settings: { teams: false, visibility: "private", timeLimit: "10m", turnSeconds: 60 },
        turns: 12,
        startedAt: new Date(Date.UTC(2026, 9, 20, 10, 0, n)),
        endedAt: new Date(Date.UTC(2026, 9, 20, 10, 10, n)),
        players: [
            seat({ seat: 0, userId: felix.id, displayName: "Felix", won: true, netWorth: 30 }),
            seat({ seat: 1, userId: ada, displayName: "Ada", netWorth: 12, completeSets: 2 }),
            seat({ seat: 2, displayName: "Bot", isBot: true, netWorth: 12, completeSets: 1 }),
        ],
        coins: null,
        ...over,
    };
}

function memoryMatches(rows: MatchRow[], events: EventRow[] = []) {
    const asked: {
        limit: number;
        before: string | null;
    }[] = [];
    const mine = (userId: string) =>
        rows
            .filter((r) => r.players.some((p) => p.userId === userId))
            .sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime() || (a.id < b.id ? 1 : -1));
    const repository: MatchesRepository = {
        page(userId, limit, before) {
            asked.push({
                limit,
                before: before ? `${before.endedAt.getTime()}.${before.id}` : null,
            });
            const older = mine(userId).filter(
                (r) =>
                    !before ||
                    r.endedAt < before.endedAt ||
                    (r.endedAt.getTime() === before.endedAt.getTime() && r.id < before.id)
            );
            return Promise.resolve(older.slice(0, limit));
        },
        find: (id, userId) => Promise.resolve(mine(userId).find((r) => r.id === id) ?? null),
        events: () => Promise.resolve(events),
    };
    return { repository, asked };
}

function appWith(repository: MatchesRepository, player: Player | null = felix, rows = {}) {
    const config = createConfigService({ repository: configRows(rows), logger });
    return buildTestApp({
        matches: {
            lookupPlayer: () => Promise.resolve(player),
            matches: createMatchesService({ repository, config }),
        },
    });
}

describe("GET /me/matches", () => {
    test("needs a session", async () => {
        const res = await request(appWith(memoryMatches([]).repository, null))
            .get("/api/v1/me/matches")
            .expect(401);
        expect(res.body.error).toMatchObject({ code: "UNAUTHORIZED" });
    });
    test("summarises each match with places, your seat, and the kind", async () => {
        const coin = matchRow(2, { coins: { entry: 1000, net: 2000 } });
        const { repository } = memoryMatches([matchRow(1), coin]);
        const res = await request(appWith(repository)).get("/api/v1/me/matches").expect(200);
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.body.nextBefore).toBeNull();
        const [first, second] = res.body.matches;
        expect(first).toMatchObject({
            id: coin.id,
            kind: "coinTable",
            coinTable: { entry: 1000, net: 2000 },
            winReason: "goal",
            durationSeconds: 600,
            turns: 12,
            teams: false,
            you: { seat: 0, won: true, place: 1 },
        });
        expect(second).toMatchObject({ kind: "privateRoom", coinTable: null });
        expect(first.players).toEqual([
            {
                seat: 0,
                playerId: felix.id,
                name: "Felix",
                isBot: false,
                team: null,
                won: true,
                place: 1,
                netWorth: 30,
                completeSets: 0,
            },
            {
                seat: 1,
                playerId: ada,
                name: "Ada",
                isBot: false,
                team: null,
                won: false,
                place: 2,
                netWorth: 12,
                completeSets: 2,
            },
            {
                seat: 2,
                playerId: null,
                name: "Bot",
                isBot: true,
                team: null,
                won: false,
                place: 3,
                netWorth: 12,
                completeSets: 1,
            },
        ]);
    });
    test("pages newest first with nextBefore, using the configured page size", async () => {
        const rows = [1, 2, 3, 4, 5].map((n) => matchRow(n));
        const newestFirst = rows.map((r) => r.id).reverse();
        const { repository, asked } = memoryMatches(rows);
        const app = appWith(repository, felix, { "matches.pageSize": { default: 2, max: 3 } });
        const first = await request(app).get("/api/v1/me/matches").expect(200);
        expect(idsOf(first.body)).toEqual(newestFirst.slice(0, 2));
        expect(asked[0]).toEqual({ limit: 3, before: null });
        const next = await request(app)
            .get("/api/v1/me/matches")
            .query({ before: first.body.nextBefore, limit: 10 })
            .expect(200);
        expect(idsOf(next.body)).toEqual(newestFirst.slice(2));
        expect(next.body.nextBefore).toBeNull();
    });
    test("rejects a bad limit or cursor with VALIDATION_ERROR", async () => {
        const app = appWith(memoryMatches([]).repository);
        const limit = await request(app).get("/api/v1/me/matches?limit=0").expect(400);
        expect(limit.body.error).toMatchObject({ code: "VALIDATION_ERROR" });
        expect(typeof limit.body.error.requestId).toBe("string");
        const cursor = await request(app).get("/api/v1/me/matches?before=nope").expect(400);
        expect(cursor.body.error.code).toBe("VALIDATION_ERROR");
    });
});
describe("GET /matches/:id", () => {
    test("returns per-seat stats and settings to a participant", async () => {
        const row = matchRow(1, {
            settings: { teams: true, visibility: "public", setsToWin: 3, cashToWin: 15 },
            reason: "timeUp",
            players: [
                seat({ seat: 0, userId: felix.id, won: true, netWorth: 20, steals: 2 }),
                seat({ seat: 1, userId: ada, netWorth: 25, vetoes: 1 }),
                seat({ seat: 2, isBot: true, won: true, netWorth: 5, collected: 7 }),
                seat({ seat: 3, isBot: true, netWorth: 10, bank: 4 }),
            ],
        });
        const res = await request(appWith(memoryMatches([row]).repository))
            .get(`/api/v1/matches/${row.id}`)
            .expect(200);
        expect(res.body.match).toMatchObject({
            kind: "publicRoom",
            teams: true,
            winReason: "timeUp",
            settings: {
                teams: true,
                visibility: "public",
                setsToWin: 3,
                cashToWin: 15,
                timeLimit: null,
                turnSeconds: null,
            },
            you: { seat: 0, won: true, place: 1 },
        });
        const players = z
            .object({
                match: z.object({
                    players: z.array(z.object({ team: z.unknown(), place: z.number() })),
                }),
            })
            .parse(res.body).match.players;
        expect(players.map((p) => [p.team, p.place])).toEqual([
            [0, 1],
            [1, 3],
            [0, 1],
            [1, 4],
        ]);
        expect(res.body.match.players[0]).toMatchObject({ steals: 2, vetoes: 0, bank: 0 });
        expect(res.body.match.players[2]).toMatchObject({ collected: 7, playerId: null });
    });
    test("is 404 for someone who didn't play, an unknown id, or a malformed id", async () => {
        const row = matchRow(1);
        const outsider: Player = {
            id: "33333333-3333-4333-8333-333333333333",
            name: "X",
            image: null,
            emailVerified: true,
        };
        const app = appWith(memoryMatches([row]).repository, outsider);
        const res = await request(app).get(`/api/v1/matches/${row.id}`).expect(404);
        expect(res.body.error).toMatchObject({ code: "NOT_FOUND", message: "Match not found" });
        await request(app)
            .get(`/api/v1/matches/${matchRow(9).id}`)
            .expect(404);
        await request(app).get("/api/v1/matches/not-a-uuid").expect(404);
        await request(app).get(`/api/v1/matches/${row.id}/events`).expect(404);
    });
});
describe("GET /matches/:id/events", () => {
    const at = new Date(Date.UTC(2026, 9, 20, 10, 0, 0));
    const events: EventRow[] = [
        { seq: 0, type: "cards.drawn", payload: draw(0, ["a", "b"]), at },
        { seq: 1, type: "cards.drawn", payload: draw(1, ["c", "d"]), at },
        { seq: 2, type: "cards.drawn", payload: draw(2, ["e"]), at },
        { seq: 3, type: "card.banked", payload: { type: "card.banked", seat: 1, cardId: "c" }, at },
    ];

    function draw(s: number, cardIds: string[]) {
        return { type: "cards.drawn", seat: s, count: cardIds.length, cardIds };
    }

    test("returns the log in order with other seats' draws hidden", async () => {
        const row = matchRow(1);
        const res = await request(appWith(memoryMatches([row], events).repository))
            .get(`/api/v1/matches/${row.id}/events`)
            .expect(200);
        expect(res.body.events).toEqual([
            { seq: 0, at: at.toISOString(), event: draw(0, ["a", "b"]) },
            { seq: 1, at: at.toISOString(), event: { ...draw(1, ["c", "d"]), cardIds: [] } },
            { seq: 2, at: at.toISOString(), event: { ...draw(2, ["e"]), cardIds: [] } },
            { seq: 3, at: at.toISOString(), event: events[3]?.payload },
        ]);
    });
    test("shows a teammate's draws in Teams", async () => {
        const row = matchRow(1, {
            settings: { teams: true },
            players: [0, 1, 2, 3].map((s) =>
                seat({ seat: s, userId: s === 0 ? felix.id : null, won: s % 2 === 0 })
            ),
        });
        const res = await request(appWith(memoryMatches([row], events).repository))
            .get(`/api/v1/matches/${row.id}/events`)
            .expect(200);
        const cards = z
            .object({
                events: z.array(z.object({ event: z.object({ cardIds: z.unknown().optional() }) })),
            })
            .parse(res.body)
            .events.map((e) => e.event.cardIds);
        expect(cards).toEqual([["a", "b"], [], ["e"], undefined]);
    });
});
