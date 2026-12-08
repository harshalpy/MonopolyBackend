import { loadEnv } from "@/config/env";
import { eq, inArray } from "drizzle-orm";
import { testDatabases } from "../helpers";
import { users, matches, matchPlayers } from "@/db/schema";
import type { MatchRecord } from "@/modules/game/game.types";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createStatsRepository } from "@/modules/stats/repository/stats";
import { createMatchHistoryRepository } from "@/modules/game/repository/game";
import { createRewardsRepository } from "@/modules/rewards/repository/rewards";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const databases = testDatabases(env);

const owner = databases.owner.db;

const [alice, bob] = [crypto.randomUUID(), crypto.randomUUID()];

const ids: [string, string, string] = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
];

const day = Date.UTC(2098, 5, 1);

interface SeatInput {
    playerId: string | null;
    isBot: boolean;
    away?: boolean;
}

function finished(matchId: string, seats: SeatInput[]): MatchRecord {
    const record = {
        version: 1,
        matchId,
        roomCode: "ITHIST",
        settings: {},
        startedAt: day,
        seats: seats.map((s, seat) => ({
            seat,
            name: s.isBot ? "Bot" : "P",
            image: null,
            botLevel: "normal",
            idleTurns: 0,
            connected: true,
            ...s,
            away: s.away ?? false,
        })),
        state: {
            turn: { number: 5 },
            result: {
                reason: "goal",
                winnerSeats: [0],
                standings: seats.map((_, seat) => ({
                    seat,
                    netWorth: 10 - seat,
                    completeSets: 1,
                    bank: 3,
                })),
            },
        },
    };
    return record as unknown as MatchRecord;
}

beforeAll(async () => {
    await owner
        .insert(users)
        .values([alice, bob].map((id) => ({ id, name: "P", email: `${id}@test.local` })));
    const history = createMatchHistoryRepository(databases.app.db);
    const human = (playerId: string, away = false) => ({ playerId, isBot: false, away });
    const bot = { playerId: null, isBot: true };
    await history.saveFinished(finished(ids[0], [human(alice), human(bob)]), [], day + 1000);
    await history.saveFinished(finished(ids[1], [human(alice), bot]), [], day + 2000);
    await history.saveFinished(finished(ids[2], [human(alice, true), human(bob)]), [], day + 3000);
});
afterAll(async () => {
    await owner.delete(matches).where(inArray(matches.id, ids));
    await owner.delete(users).where(inArray(users.id, [alice, bob]));
    await databases.close();
});
describe("finished match history (PostgreSQL)", () => {
    test("each seat stores the match's end time, whether it was away, and the human count", async () => {
        const rows = await owner
            .select({
                matchId: matchPlayers.matchId,
                seat: matchPlayers.seat,
                endedAt: matchPlayers.endedAt,
                away: matchPlayers.away,
                humans: matches.humanSeats,
            })
            .from(matchPlayers)
            .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
            .where(inArray(matchPlayers.matchId, ids));
        const third = rows.filter((r) => r.matchId === ids[2]);
        expect(third.map((r) => [r.seat, r.away, r.humans])).toEqual(
            expect.arrayContaining([
                [0, true, 2],
                [1, false, 2],
            ])
        );
        expect(rows.find((r) => r.matchId === ids[1])?.humans).toBe(1);
        expect(rows.every((r) => r.endedAt.getTime() > day)).toBe(true);
    });
    test("match milestones count finished seats that weren't away, including vs bots", async () => {
        const rewards = createRewardsRepository(databases.app.db);
        const from = new Date(day);
        const to = new Date(day + 86400000);
        // alice: vs bob, vs bot, away vs bob → 2. bob: vs alice twice (second while alice away) → 2.
        expect(await rewards.matchesBetween(alice, from, to)).toBe(2);
        expect(await rewards.matchesBetween(bob, from, to)).toBe(2);
        expect(await rewards.matchesBetween(bob, to, new Date(+to + 1))).toBe(0);
    });
    test("recent stats read newest first from the player's seats", async () => {
        const stats = await createStatsRepository(databases.app.db).forPlayer(alice, alice);
        expect(stats.recent.slice(0, 3).map((r) => r.matchId)).toEqual([ids[2], ids[1], ids[0]]);
        expect(stats.recent[0]?.players).toBe(2);
    });
});
