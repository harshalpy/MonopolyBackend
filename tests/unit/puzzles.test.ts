import request from "supertest";
import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { invariantProblems } from "@/engine/simulate";
import { buildTestApp, baseEnvVars } from "../helpers";
import type { Player } from "@/modules/players/player";
import { TUTORIAL } from "@/modules/puzzles/puzzles.lessons";
import type { Puzzle } from "@/modules/puzzles/puzzles.types";
import { simulateDailyCandidate, type Intent } from "@/engine";
import type { SolveReward } from "@/modules/puzzles/puzzles.rewards";
import { configRows, memoryStore, memoryDailyPuzzles } from "./fakes";
import { createConfigService } from "@/modules/config/service/config";
import { createPuzzleService } from "@/modules/puzzles/service/puzzles";
import type { DailyRepository } from "@/modules/puzzles/repository/puzzles";
import { guideFor, newSession, playMove } from "@/modules/puzzles/puzzles.play";
import { createPuzzleSessionRepository } from "@/modules/puzzles/repository/puzzles";
import { buildDailyPuzzle, createDailyPuzzles } from "@/modules/puzzles/puzzles.daily";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const felix: Player = { id: "u1", name: "Felix", image: null, emailVerified: true };

function lesson(id: string) {
    const found = TUTORIAL.find((p) => p.id === id);
    if (!found) throw new Error(`No lesson ${id}`);
    return found;
}

function playLine(puzzle: Puzzle, line: Intent[]) {
    let session = newSession(puzzle, {
        id: "s1",
        playerId: "u1",
        day: null,
        attempt: null,
        startedAt: 0,
    });
    for (const intent of line) {
        const result = playMove(puzzle, session, intent);
        if (!result.ok) throw new Error(`${intent.kind}: ${result.error.message}`);
        session = result.session;
    }
    return session;
}

const LINES: Record<string, Intent[]> = {
    bank: [
        { kind: "bank", cardId: "money-5-a" },
        { kind: "bank", cardId: "money-3-a" },
    ],
    build: [
        {
            kind: "lay",
            cardId: "prop-harbor-lane-lantern-pier",
            asDistrict: "harbor-lane",
            setId: "fixture-set-1",
        },
    ],
    rent: [
        {
            kind: "rent",
            cardId: "rent-evergreen-heights-midnight-bay-a",
            district: "midnight-bay",
        },
    ],
    upgrade: [
        { kind: "place", cardId: "action-storefront-a", setId: "fixture-set-1" },
        { kind: "place", cardId: "action-skyscraper-a", setId: "fixture-set-1" },
        { kind: "rent", cardId: "rent-harbor-lane-sky-terrace-a", district: "harbor-lane" },
    ],
    steal: [
        {
            kind: "action",
            cardId: "action-quick-grab-a",
            targetSeat: 1,
            targetCardId: "prop-crimson-plaza-scarlet-gate",
        },
    ],
    win: [
        {
            kind: "lay",
            cardId: "prop-sky-terrace-aurora-way",
            asDistrict: "sky-terrace",
            setId: "fixture-set-3",
        },
        { kind: "bank", cardId: "money-3-a" },
    ],
};

describe("tutorial lessons", () => {
    test("every lesson starts from a valid table with the player to move", () => {
        for (const puzzle of TUTORIAL) {
            expect(invariantProblems(puzzle.state)).toEqual([]);
            expect(puzzle.state.turn.seat).toBe(puzzle.seat);
        }
    });
    test.each(Object.keys(LINES))("the %s lesson is solved by its intended line", (id) => {
        expect(playLine(lesson(id), LINES[id] ?? []).status).toBe("solved");
    });
    test.each(TUTORIAL.map((p) => p.id))("following only the guide solves the %s lesson", (id) => {
        const puzzle = lesson(id);
        let session = newSession(puzzle, {
            id: "s",
            playerId: "u1",
            day: null,
            attempt: null,
            startedAt: 0,
        });
        const said: string[] = [];
        while (session.status === "playing") {
            const guide = guideFor(puzzle, session);
            if (!guide)
                throw new Error(`No guide in the ${id} lesson after ${session.moves.join(", ")}`);
            said.push(guide.say);
            const result = playMove(puzzle, session, guide.intent);
            if (!result.ok) throw new Error(result.error.message);
            session = result.session;
        }
        expect(session.status).toBe("solved");
        expect(said.length).toBeGreaterThan(0);
        expect(guideFor(puzzle, session)).toBeNull();
    });
    test("the Veto lesson is solved whether or not Ava answers with a Veto", () => {
        const puzzle = lesson("veto");
        let session = playLine(puzzle, [
            { kind: "action", cardId: "action-collect-dues-a", targetSeat: 1 },
        ]);
        if (session.status === "playing") {
            const result = playMove(puzzle, session, {
                kind: "respond",
                targetSeat: 1,
                vetoCardId: "action-veto-a",
            });
            if (!result.ok) throw new Error(result.error.message);
            session = result.session;
        }
        expect(session.status).toBe("solved");
    });
    test("ending the turn before the goal fails the puzzle and blocks further moves", () => {
        const puzzle = lesson("bank");
        const session = playLine(puzzle, [{ kind: "endTurn" }]);
        expect(session.status).toBe("failed");
        const after = playMove(puzzle, session, { kind: "bank", cardId: "money-5-a" });
        expect(after.ok).toBe(false);
    });
});
describe("Daily Deal", () => {
    test("the same day always builds the same winnable puzzle", async () => {
        const first = await buildDailyPuzzle("2026-10-21");
        expect(first).not.toBeNull();
        expect(await buildDailyPuzzle("2026-10-21")).toEqual(first);
        expect(first?.goal).toEqual({ kind: "win" });
        expect(invariantProblems(first?.state ?? lesson("bank").state)).toEqual([]);
    });
    test("building yields to the event loop between seeds", async () => {
        let timerRan = false;
        setImmediate(() => {
            timerRan = true;
        });
        const puzzle = await buildDailyPuzzle("2026-10-22");
        expect(puzzle?.id).toBe("daily-2026-10-22");
        expect(timerRan).toBe(true);
    });
    test("one instance builds a day; the others read the stored puzzle", async () => {
        const repository = memoryDailyPuzzles();
        const built: string[] = [];
        const build = (day: string) => {
            built.push(day);
            return buildDailyPuzzle(day);
        };
        const [a, b] = [
            createDailyPuzzles({ repository, logger, build }),
            createDailyPuzzles({ repository, logger, build }),
        ];
        const [first, second] = await Promise.all([a.get("2026-10-21"), b.get("2026-10-21")]);
        expect(built).toEqual(["2026-10-21"]);
        expect(second).toEqual(first);
        expect(repository.puzzles.get("2026-10-21")).toEqual(first);
        expect(repository.locks.size).toBe(0);
        expect(await a.get("2026-10-21")).toBe(first);
    });
    test("a lock held past the wait builds here, and a broken store still serves", async () => {
        const repository = memoryDailyPuzzles();
        repository.locks.set("2026-10-21", "someone-else");
        const built: string[] = [];
        const build = (day: string) => {
            built.push(day);
            return buildDailyPuzzle(day);
        };
        const waiting = createDailyPuzzles({ repository, logger, build, waitMs: 300 });
        expect((await waiting.get("2026-10-21"))?.id).toBe("daily-2026-10-21");
        expect(built).toEqual(["2026-10-21"]);
        const broken = {
            ...repository,
            get: () => Promise.reject(new Error("Redis is down")),
        };
        const offline = createDailyPuzzles({ repository: broken, logger, build });
        expect((await offline.get("2026-10-22"))?.id).toBe("daily-2026-10-22");
    });
});

interface Row {
    attempts: number;
    solved: boolean;
    coins: number;
    reward: SolveReward | null;
}

function memoryDaily(solvedBefore: string[] = []): DailyRepository {
    const rows = new Map<string, Row>(
        solvedBefore.map((day) => [
            `u1:${day}`,
            { attempts: 1, solved: true, coins: 0, reward: null },
        ])
    );
    const solvedDays = (userId: string) =>
        Promise.resolve(
            [...rows.entries()]
                .filter(([key, row]) => key.startsWith(`${userId}:`) && row.solved)
                .map(([key]) => key.slice(userId.length + 1))
                .sort()
                .reverse()
        );
    const get = (userId: string, day: string) => {
        const row = rows.get(`${userId}:${day}`);
        return Promise.resolve(
            row ? { ...row, solvedAttempt: null, solvedMs: null, line: null } : null
        );
    };
    return {
        get,
        status: async (userId, day) => ({
            result: await get(userId, day),
            days: await solvedDays(userId),
        }),
        solvedDays,
        startAttempt(userId, day, max) {
            const key = `${userId}:${day}`;
            const row = rows.get(key) ?? { attempts: 0, solved: false, coins: 0, reward: null };
            if (row.attempts >= max || row.solved) return Promise.resolve(null);
            rows.set(key, { ...row, attempts: row.attempts + 1 });
            return Promise.resolve(row.attempts + 1);
        },
        recordSolve(userId, day, { reward }) {
            const key = `${userId}:${day}`;
            const row = rows.get(key);
            if (!row || row.solved) return Promise.resolve(false);
            rows.set(key, { ...row, solved: true, coins: reward.coins, reward });
            return Promise.resolve(true);
        },
        leaderboard: () =>
            Promise.resolve([
                { userId: "u1", name: "Felix", image: null, attempts: 1, ms: 900, coins: 4250 },
            ]),
        solvers: () => Promise.resolve(1),
        standing: () => Promise.resolve(null),
    };
}

async function dailyLine(day: string): Promise<Intent[]> {
    const state = (await buildDailyPuzzle(day))?.state;
    for (let i = 0; i < 200; i++) {
        const found = simulateDailyCandidate(`daily:${day}:${i}`, {
            seats: 3,
            settings: { setsToWin: 3, cashToWin: 15, timeLimitMs: null, teams: null },
        });
        if (found && Bun.deepEquals(found.start, state)) return found.line;
    }
    throw new Error(`No line for ${day}`);
}

function puzzleService(daily = memoryDaily()) {
    const config = createConfigService({
        repository: configRows({ "daily.attempts": 2 }),
        logger,
    });
    return createPuzzleService({
        sessions: createPuzzleSessionRepository(memoryStore()),
        daily,
        dailyPuzzles: createDailyPuzzles({ repository: memoryDailyPuzzles(), logger }),
        config,
        now: () => Date.parse("2026-10-23T09:00:00Z"),
    });
}

function appWith(player: Player | null, puzzles = puzzleService()) {
    return buildTestApp({
        puzzles: { lookupPlayer: () => Promise.resolve(player), puzzles },
    });
}

async function solveDaily(app: ReturnType<typeof appWith>, sessionId: string) {
    let last = await request(app).get("/api/v1/daily");
    for (const intent of await dailyLine("2026-10-23")) {
        last = await request(app)
            .post(`/api/v1/puzzles/${sessionId}/intent`)
            .send({ intent })
            .expect(200);
        if (last.body.session.status !== "playing") break;
    }
    return last;
}

describe("/api/v1 puzzle routes", () => {
    test("lists the tutorial lessons without a session", async () => {
        const res = await request(appWith(null)).get("/api/v1/tutorial").expect(200);
        const lessons = res.body.lessons as {
            id: string;
        }[];
        expect(lessons.map((l) => l.id)).toEqual(TUTORIAL.map((p) => p.id));
    });
    test("starting a puzzle needs a session and a known lesson", async () => {
        await request(appWith(null))
            .post("/api/v1/puzzles")
            .send({ kind: "tutorial", lessonId: "bank" })
            .expect(401);
        const app = appWith(felix);
        const missing = await request(app)
            .post("/api/v1/puzzles")
            .send({ kind: "tutorial", lessonId: "nope" })
            .expect(404);
        expect(missing.body.error.code).toBe("NOT_FOUND");
        const invalid = await request(app).post("/api/v1/puzzles").send({ kind: "x" }).expect(400);
        expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
    });
    test("plays a lesson move by move and reports the goal", async () => {
        const app = appWith(felix);
        const started = await request(app)
            .post("/api/v1/puzzles")
            .send({ kind: "tutorial", lessonId: "build" })
            .expect(201);
        expect(started.body.session.status).toBe("playing");
        expect(started.body.session.guide).toMatchObject({
            intent: { kind: "lay", cardId: "prop-harbor-lane-lantern-pier" },
            step: 1,
            steps: 1,
        });
        expect(started.body.game.type).toBe("game.state");
        expect(started.body.game.legal.length).toBeGreaterThan(0);
        const id = started.body.session.id as string;
        const illegal = await request(app)
            .post(`/api/v1/puzzles/${id}/intent`)
            .send({ intent: { kind: "bank", cardId: "prop-harbor-lane-lantern-pier" } })
            .expect(422);
        expect(illegal.body.error).toMatchObject({ code: "ILLEGAL_MOVE" });
        expect(typeof illegal.body.error.requestId).toBe("string");
        const solved = await request(app)
            .post(`/api/v1/puzzles/${id}/intent`)
            .send({ intent: LINES.build?.[0] })
            .expect(200);
        expect(solved.body.session.status).toBe("solved");
        expect(solved.body.session.guide).toBeNull();
        expect(solved.body.game.events).toContainEqual(
            expect.objectContaining({
                type: "property.laid",
                cardId: "prop-harbor-lane-lantern-pier",
            })
        );
    });
    test("the Daily Deal hub returns status and leaderboard together", async () => {
        const app = appWith(felix);
        const hub = await request(app).get("/api/v1/daily/hub").expect(200);
        expect(hub.body.daily).toMatchObject({
            day: "2026-10-23",
            number: 3,
            attempts: { used: 0, max: 2 },
            solved: false,
        });
        expect(hub.body.leaderboard).toMatchObject({
            day: "2026-10-23",
            solvers: 1,
            entries: [expect.objectContaining({ name: "Felix", you: true })],
        });
    });

    test("the Daily Deal counts attempts and stops at the limit", async () => {
        const app = appWith(felix);
        const before = await request(app).get("/api/v1/daily").expect(200);
        expect(before.body.daily).toMatchObject({
            day: "2026-10-23",
            number: 3,
            attempts: { used: 0, max: 2 },
            solved: false,
        });
        const start = () => request(app).post("/api/v1/puzzles").send({ kind: "daily" });
        const giveUp = async (id: string) => {
            let intent: unknown = { kind: "endTurn" };
            for (let step = 0; step < 5 && intent; step++) {
                const res = await request(app)
                    .post(`/api/v1/puzzles/${id}/intent`)
                    .send({ intent })
                    .expect(200);
                if (res.body.session.status !== "playing") return;
                intent = (res.body.game.legal as unknown[])[0];
            }
            throw new Error("the attempt didn't end");
        };
        const first = await start().expect(201);
        const reopened = await start().expect(201);
        expect(reopened.body.session).toMatchObject({ id: first.body.session.id, attempt: 1 });
        await giveUp(first.body.session.id as string);
        const second = await start().expect(201);
        expect(second.body.session.attempt).toBe(2);
        await giveUp(second.body.session.id as string);
        const blocked = await request(app)
            .post("/api/v1/puzzles")
            .send({ kind: "daily" })
            .expect(409);
        expect(blocked.body.error.code).toBe("CONFLICT");
        const board = await request(app).get("/api/v1/daily/leaderboard").expect(200);
        expect(board.body.entries).toEqual([
            { name: "Felix", image: null, attempts: 1, ms: 900, coins: 4250, rank: 1, you: true },
        ]);
        expect(board.body).toMatchObject({ solvers: 1, me: null });
    });
    test("the board lists the top solvers and adds your own place when you're further down", async () => {
        const top = Array.from({ length: 5 }, (_, i) => ({
            userId: `p${i}`,
            name: `P${i}`,
            image: null,
            attempts: 1,
            ms: 1000 + i,
            coins: 4000,
        }));
        const daily = {
            ...memoryDaily(),
            leaderboard: () => Promise.resolve(top),
            solvers: () => Promise.resolve(12),
            standing: () =>
                Promise.resolve({
                    userId: "u1",
                    name: "Felix",
                    image: null,
                    attempts: 3,
                    ms: 90000,
                    coins: 1200,
                    rank: 12,
                }),
        };
        const board = await request(appWith(felix, puzzleService(daily)))
            .get("/api/v1/daily/leaderboard")
            .expect(200);
        const entries = board.body.entries as {
            rank: number;
        }[];
        expect(entries).toHaveLength(5);
        expect(entries.map((e) => e.rank)).toEqual([1, 2, 3, 4, 5]);
        expect(board.body).toMatchObject({
            solvers: 12,
            me: { name: "Felix", rank: 12, attempts: 3, you: true },
        });
    });
    test("solving the Daily Deal pays base, speed, and streak Coins once", async () => {
        const app = appWith(felix, puzzleService(memoryDaily(["2026-10-21", "2026-10-22"])));
        const before = await request(app).get("/api/v1/daily").expect(200);
        expect(before.body.daily).toMatchObject({
            rewards: { attempts: [3000, 2000], speedBonus: 1000 },
            coinsEarned: null,
            streak: { current: 2, solvedToday: false },
        });
        expect((before.body.daily.streak.timeline as unknown[]).slice(0, 4)).toEqual([
            { day: 1, coins: 250, shield: false, status: "claimed" },
            { day: 2, coins: 500, shield: false, status: "claimed" },
            { day: 3, coins: 750, shield: true, status: "today" },
            { day: 4, coins: 1000, shield: false, status: "upcoming" },
        ]);
        const started = await request(app)
            .post("/api/v1/puzzles")
            .send({ kind: "daily" })
            .expect(201);
        expect(started.body.session.reward).toBeNull();
        let last = started;
        for (const intent of await dailyLine("2026-10-23")) {
            last = await request(app)
                .post(`/api/v1/puzzles/${started.body.session.id as string}/intent`)
                .send({ intent })
                .expect(200);
            if (last.body.session.status !== "playing") break;
        }
        expect(last.body.session).toMatchObject({
            status: "solved",
            reward: {
                base: 3000,
                speed: 1000,
                streak: 750,
                shield: true,
                streakDay: 3,
                coins: 4750,
            },
        });
        const after = await request(app).get("/api/v1/daily").expect(200);
        expect(after.body.daily).toMatchObject({
            solved: true,
            coinsEarned: 4750,
            streak: { current: 3, solvedToday: true },
        });
        expect(after.body.daily.streak.timeline[2].status).toBe("earned");
    });
    test("an unverified email solves and keeps its streak, but earns no Coins", async () => {
        const unverified = { ...felix, emailVerified: false };
        const app = appWith(unverified, puzzleService(memoryDaily(["2026-10-22"])));
        const started = await request(app).post("/api/v1/puzzles").send({ kind: "daily" });
        const last = await solveDaily(app, started.body.session.id as string);
        expect(last.body.session).toMatchObject({
            status: "solved",
            reward: { coins: 0, base: 0, speed: 0, streak: 0, shield: false, streakDay: 2 },
        });
        const after = await request(app).get("/api/v1/daily").expect(200);
        expect(after.body.daily).toMatchObject({ coinsEarned: 0, streak: { current: 2 } });
    });
    test("a solve pays by attempts used, even on a session started earlier", async () => {
        const daily = memoryDaily();
        const app = appWith(felix, puzzleService(daily));
        const early = await request(app).post("/api/v1/puzzles").send({ kind: "daily" });
        expect(early.body.session.attempt).toBe(1);
        expect(await daily.startAttempt("u1", "2026-10-23", 2)).toBe(2);
        const last = await solveDaily(app, early.body.session.id as string);
        expect(last.body.session).toMatchObject({ status: "solved", reward: { base: 2000 } });
    });
    test("another player's session can't be played", async () => {
        const shared = puzzleService();
        const started = await request(appWith(felix, shared))
            .post("/api/v1/puzzles")
            .send({ kind: "tutorial", lessonId: "bank" })
            .expect(201);
        const rival: Player = { id: "u2", name: "Rival", image: null, emailVerified: true };
        await request(appWith(rival, shared))
            .post(`/api/v1/puzzles/${started.body.session.id as string}/intent`)
            .send({ intent: { kind: "endTurn" } })
            .expect(404);
    });
});
