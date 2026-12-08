import type { RedisClient } from "bun";
import type { Database } from "@/db/client";
import { withTimeout } from "@/lib/with-timeout";
import type { JsonStore } from "@/redis/json-store";
import { withUser, withSystem, type Tx } from "@/db/context";
import { users, dailyResults, currencyLedger } from "@/db/schema";
import type { SolveReward } from "@/modules/puzzles/puzzles.rewards";
import { or, and, eq, sql, asc, gte, lt, desc, count } from "drizzle-orm";
import type { Puzzle, PuzzleSession } from "@/modules/puzzles/puzzles.types";

const SESSION_TTL_SECONDS = 2 * 60 * 60;

const ttl = { ttlSeconds: SESSION_TTL_SECONDS };

export interface PuzzleSessionRepository {
    get: (id: string) => Promise<PuzzleSession | null>;
    create: (session: PuzzleSession) => Promise<boolean>;
    save: (session: PuzzleSession) => Promise<boolean>;
    latestDaily: (playerId: string, day: string) => Promise<string | null>;
    setLatestDaily: (playerId: string, day: string, sessionId: string) => Promise<void>;
}

interface DailyPointer {
    version: number;
    sessionId: string;
}

export function createPuzzleSessionRepository(store: JsonStore): PuzzleSessionRepository {
    const key = (id: string) => `puzzle:${id}`;
    const dailyKey = (playerId: string, day: string) => `puzzle:daily:${day}:${playerId}`;
    return {
        get: (id) => store.get<PuzzleSession>(key(id)),
        create: (session) => store.compareAndSet(key(session.id), -1, session, ttl),
        save: (session) => store.compareAndSet(key(session.id), session.version - 1, session, ttl),
        async latestDaily(playerId, day) {
            return (await store.get<DailyPointer>(dailyKey(playerId, day)))?.sessionId ?? null;
        },
        async setLatestDaily(playerId, day, sessionId) {
            const pointerKey = dailyKey(playerId, day);
            const current = await store.get<DailyPointer>(pointerKey);
            const pointer: DailyPointer = { version: (current?.version ?? 0) + 1, sessionId };
            await store.compareAndSet(pointerKey, current?.version ?? -1, pointer, ttl);
        },
    };
}

const PUZZLE_TTL_SECONDS = 4 * 24 * 60 * 60;

const BUILD_LOCK_SECONDS = 120;

const puzzleKey = (day: string) => `daily:puzzle:${day}`;

const UNLOCK = `
    if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
    return 0
`;

export interface DailyPuzzleRepository {
    get: (day: string) => Promise<{
        puzzle: Puzzle | null;
    } | null>;
    put: (day: string, puzzle: Puzzle | null) => Promise<void>;
    lock: (day: string) => Promise<string | null>;
    unlock: (day: string, token: string) => Promise<void>;
}

export function createDailyPuzzleRepository(client: RedisClient): DailyPuzzleRepository {
    const send = async (command: string, args: string[], label: string): Promise<unknown> => {
        if (!client.connected) await withTimeout(client.connect(), 2000, "Redis connect");
        return withTimeout(client.send(command, args), 2000, label);
    };
    return {
        async get(day) {
            const raw = await send("GET", [puzzleKey(day)], "Daily puzzle read");
            return typeof raw === "string"
                ? (JSON.parse(raw) as {
                      puzzle: Puzzle | null;
                  })
                : null;
        },
        async put(day, puzzle) {
            const value = JSON.stringify({ puzzle });
            await send(
                "SET",
                [puzzleKey(day), value, "EX", String(PUZZLE_TTL_SECONDS)],
                "Daily puzzle write"
            );
        },
        async lock(day) {
            const token = crypto.randomUUID();
            const lockKey = `${puzzleKey(day)}:lock`;
            const args = [lockKey, token, "NX", "EX", String(BUILD_LOCK_SECONDS)];
            return (await send("SET", args, "Daily puzzle lock")) === "OK" ? token : null;
        },
        async unlock(day, token) {
            await send("EVAL", [UNLOCK, "1", `${puzzleKey(day)}:lock`, token], "Daily unlock");
        },
    };
}

interface DailyResult {
    attempts: number;
    solved: boolean;
    solvedAttempt: number | null;
    solvedMs: number | null;
    line: string[] | null;
    coins: number;
    reward: SolveReward | null;
}

interface LeaderboardEntry {
    userId: string;
    name: string;
    image: string | null;
    attempts: number;
    ms: number;
    coins: number;
}

export interface DailyRepository {
    get: (userId: string, day: string) => Promise<DailyResult | null>;
    status: (
        userId: string,
        day: string,
        since: string
    ) => Promise<{ result: DailyResult | null; days: string[] }>;
    startAttempt: (userId: string, day: string, max: number) => Promise<number | null>;
    solvedDays: (userId: string, since: string) => Promise<string[]>;
    recordSolve: (
        userId: string,
        day: string,
        solve: {
            attempt: number;
            ms: number;
            line: string[];
            reward: SolveReward;
        }
    ) => Promise<boolean>;
    leaderboard: (day: string, limit: number) => Promise<LeaderboardEntry[]>;
    solvers: (day: string) => Promise<number>;
    standing: (
        userId: string,
        day: string
    ) => Promise<
        | (LeaderboardEntry & {
              rank: number;
          })
        | null
    >;
}

const resultColumns = {
    attempts: dailyResults.attempts,
    solved: dailyResults.solved,
    solvedAttempt: dailyResults.solvedAttempt,
    solvedMs: dailyResults.solvedMs,
    line: dailyResults.line,
    coins: dailyResults.coins,
    reward: dailyResults.reward,
};

const boardColumns = {
    userId: dailyResults.userId,
    name: users.name,
    image: users.image,
    attempts: dailyResults.solvedAttempt,
    ms: dailyResults.solvedMs,
    coins: dailyResults.coins,
};

const resultOf = (userId: string, day: string) =>
    and(eq(dailyResults.userId, userId), eq(dailyResults.day, day));

interface Solve {
    userId: string;
    day: string;
    attempt: number;
    ms: number;
    line: string[];
    reward: SolveReward;
}

async function recordSolveIn(tx: Tx, { userId, day, attempt, ms, line, reward }: Solve) {
    const solved = await tx
        .update(dailyResults)
        .set({
            solved: true,
            solvedAttempt: attempt,
            solvedMs: ms,
            line,
            coins: reward.coins,
            reward,
            updatedAt: new Date(),
        })
        .where(and(resultOf(userId, day), eq(dailyResults.solved, false)))
        .returning({ day: dailyResults.day });
    if (solved.length === 0) return false;
    const grants = [
        { currency: "coins", delta: reward.base + reward.speed, reason: "daily.solve" },
        { currency: "coins", delta: reward.streak, reason: "daily.streak" },
        { currency: "shield", delta: reward.shield ? 1 : 0, reason: "daily.streak" },
    ].filter((grant) => grant.delta > 0);
    if (grants.length > 0)
        await tx
            .insert(currencyLedger)
            .values(grants.map((grant) => ({ ...grant, userId, referenceId: day })))
            .onConflictDoNothing();
    return true;
}

async function standingIn(tx: Tx, userId: string, day: string) {
    const [mine] = await tx
        .select(boardColumns)
        .from(dailyResults)
        .innerJoin(users, eq(users.id, dailyResults.userId))
        .where(and(resultOf(userId, day), eq(dailyResults.solved, true)));
    if (mine?.attempts == null || mine.ms === null) return null;
    const [ahead] = await tx
        .select({ n: count() })
        .from(dailyResults)
        .where(
            and(
                eq(dailyResults.day, day),
                eq(dailyResults.solved, true),
                or(
                    lt(dailyResults.solvedAttempt, mine.attempts),
                    and(
                        eq(dailyResults.solvedAttempt, mine.attempts),
                        lt(dailyResults.solvedMs, mine.ms)
                    )
                )
            )
        );
    return { ...mine, attempts: mine.attempts, ms: mine.ms, rank: (ahead?.n ?? 0) + 1 };
}

export function createDailyRepository(db: Database): DailyRepository {
    return {
        async get(userId, day) {
            const [found] = await withTimeout(
                withUser(db, userId, (tx) =>
                    tx.select(resultColumns).from(dailyResults).where(resultOf(userId, day))
                ),
                5000,
                "Daily result read"
            );
            return found ?? null;
        },
        async status(userId, day, since) {
            return withTimeout(
                withUser(db, userId, async (tx) => {
                    const [[found], days] = await Promise.all([
                        tx.select(resultColumns).from(dailyResults).where(resultOf(userId, day)),
                        tx
                            .select({ day: dailyResults.day })
                            .from(dailyResults)
                            .where(
                                and(
                                    eq(dailyResults.userId, userId),
                                    eq(dailyResults.solved, true),
                                    gte(dailyResults.day, since)
                                )
                            )
                            .orderBy(desc(dailyResults.day)),
                    ]);
                    return { result: found ?? null, days: days.map((r) => r.day) };
                }),
                5000,
                "Daily status"
            );
        },
        async startAttempt(userId, day, max) {
            const { rows } = await withTimeout(
                withUser(db, userId, (tx) =>
                    tx.execute<{
                        attempts: number;
                    }>(sql`
                        insert into daily_results (user_id, day, attempts)
                        values (${userId}, ${day}, 1)
                        on conflict (user_id, day) do update
                            set attempts = daily_results.attempts + 1, updated_at = now()
                            where daily_results.attempts < ${max} and not daily_results.solved
                        returning attempts
                    `)
                ),
                5000,
                "Daily attempt"
            );
            return rows[0]?.attempts ?? null;
        },
        async solvedDays(userId, since) {
            const rows = await withTimeout(
                withUser(db, userId, (tx) =>
                    tx
                        .select({ day: dailyResults.day })
                        .from(dailyResults)
                        .where(
                            and(
                                eq(dailyResults.userId, userId),
                                eq(dailyResults.solved, true),
                                gte(dailyResults.day, since)
                            )
                        )
                        .orderBy(desc(dailyResults.day))
                ),
                5000,
                "Daily streak"
            );
            return rows.map((r) => r.day);
        },
        recordSolve: (userId, day, solve) =>
            withTimeout(
                withSystem(db, "daily.solve", (tx) => recordSolveIn(tx, { userId, day, ...solve })),
                5000,
                "Daily solve"
            ),
        async leaderboard(day, limit) {
            const rows = await withTimeout(
                withSystem(db, "daily.leaderboard", (tx) =>
                    tx
                        .select(boardColumns)
                        .from(dailyResults)
                        .innerJoin(users, eq(users.id, dailyResults.userId))
                        .where(and(eq(dailyResults.day, day), eq(dailyResults.solved, true)))
                        .orderBy(asc(dailyResults.solvedAttempt), asc(dailyResults.solvedMs))
                        .limit(limit)
                ),
                5000,
                "Daily leaderboard"
            );
            return rows.map((r) => ({ ...r, attempts: r.attempts ?? 0, ms: r.ms ?? 0 }));
        },
        async solvers(day) {
            const [result] = await withTimeout(
                withSystem(db, "daily.solvers", (tx) =>
                    tx
                        .select({ n: count() })
                        .from(dailyResults)
                        .where(and(eq(dailyResults.day, day), eq(dailyResults.solved, true)))
                ),
                5000,
                "Daily solvers"
            );
            return result?.n ?? 0;
        },
        standing: (userId, day) =>
            withTimeout(
                withSystem(db, "daily.standing", (tx) => standingIn(tx, userId, day)),
                5000,
                "Daily standing"
            ),
    };
}
