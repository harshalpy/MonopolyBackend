import { AppError } from "@/lib/errors";
import type { Intent, EngineError } from "@/engine";
import type { Player } from "@/modules/players/player";
import { DAY_MS, dayOf, nextUtcMidnight } from "@/lib/time";
import { TUTORIAL } from "@/modules/puzzles/puzzles.lessons";
import type { DailyPuzzles } from "@/modules/puzzles/puzzles.daily";
import type { ConfigService } from "@/modules/config/service/config";
import type { Puzzle, PuzzleSession } from "@/modules/puzzles/puzzles.types";
import type { LeaderboardCache } from "@/modules/puzzles/repository/leaderboard-cache";
import { guideFor, newSession, playMove, puzzlePayload } from "@/modules/puzzles/puzzles.play";
import type {
    DailyRepository,
    PuzzleSessionRepository,
} from "@/modules/puzzles/repository/puzzles";
import {
    withheld,
    streakRun,
    solveReward,
    timelineFor,
    type SolveReward,
} from "@/modules/puzzles/puzzles.rewards";

const STREAK_LOOKBACK_DAYS = 366;

interface Deps {
    sessions: PuzzleSessionRepository;
    daily: DailyRepository;
    dailyPuzzles: DailyPuzzles;
    config: ConfigService;
    boardCache?: LeaderboardCache;
    onDailySolved?: (userId: string, day: string) => Promise<unknown>;
    now?: () => number;
}

export type StartInput =
    | {
          kind: "tutorial";
          lessonId: string;
      }
    | {
          kind: "daily";
      };

function describe(puzzle: Puzzle) {
    const { id, kind, title, brief, goal, hints } = puzzle;
    return { id, kind, title, brief, goal, hints };
}

type DailyResult = NonNullable<Awaited<ReturnType<DailyRepository["get"]>>>;

function progress(result: DailyResult | null, max: number) {
    if (!result)
        return {
            attempts: { used: 0, max },
            solved: false,
            solvedAttempt: null,
            solvedMs: null,
            line: null,
            coinsEarned: null,
            reward: null,
        };
    return {
        attempts: { used: result.attempts, max },
        solved: result.solved,
        solvedAttempt: result.solvedAttempt,
        solvedMs: result.solvedMs,
        line: result.line,
        coinsEarned: result.solved ? result.coins : null,
        reward: result.solved ? result.reward : null,
    };
}

function sessionBody(
    puzzle: Puzzle,
    session: PuzzleSession,
    batch: Parameters<typeof puzzlePayload>[2],
    reward: SolveReward | null = null
) {
    return {
        session: {
            id: session.id,
            status: session.status,
            attempt: session.attempt,
            moves: session.moves,
            puzzle: describe(puzzle),
            reward,
            guide: guideFor(puzzle, session),
        },
        game: puzzlePayload(puzzle, session, batch),
    };
}

const omitUser = <
    T extends {
        userId: string;
    },
>({
    userId: _userId,
    ...rest
}: T) => rest;

export function createPuzzleService(deps: Deps) {
    const { sessions, daily, dailyPuzzles, config, boardCache, now = Date.now } = deps;

    async function today() {
        const at = now();
        const day = dayOf(at);
        const puzzle = await dailyPuzzles.get(day);
        if (!puzzle) throw AppError.notFound("Today's Daily Deal isn't ready yet");
        const firstDay = await config.get("daily.firstDay");
        const number = Math.floor((Date.parse(day) - Date.parse(firstDay)) / DAY_MS) + 1;
        const resetsAt = nextUtcMidnight(Date.parse(day));
        return { day, number, puzzle, resetsAt };
    }

    async function puzzleFor(session: PuzzleSession) {
        const puzzle =
            session.kind === "daily" && session.day
                ? await dailyPuzzles.get(session.day)
                : TUTORIAL.find((p) => p.id === session.puzzleId);
        if (!puzzle) throw AppError.notFound("That puzzle is no longer available");
        return puzzle;
    }

    const since = (day: string) => dayOf(Date.parse(day) - STREAK_LOOKBACK_DAYS * DAY_MS);

    async function publicBoard(day: string, size: number) {
        const cached = await boardCache?.get(day);
        if (cached && cached.limit >= size)
            return { rows: cached.rows.slice(0, size), solvers: cached.solvers };
        const [rows, solvers] = await Promise.all([
            daily.leaderboard(day, size),
            daily.solvers(day),
        ]);
        void boardCache?.set(day, { limit: size, solvers, rows });
        return { rows, solvers };
    }

    function boardBody(
        day: string,
        rows: Awaited<ReturnType<DailyRepository["leaderboard"]>>,
        solvers: number,
        standing: Awaited<ReturnType<DailyRepository["standing"]>>,
        player: Player | null
    ) {
        const entries = rows.map(({ userId, ...entry }, i) => ({
            ...entry,
            rank: i + 1,
            you: userId === player?.id,
        }));
        const inTop = entries.some((e) => e.you);
        const me = standing && !inTop ? { ...omitUser(standing), you: true } : null;
        return { day, solvers, entries, me };
    }

    async function dailyStatus(player: Player | null) {
        const { day, number, puzzle, resetsAt } = await today();
        const [max, rules, timeline, snap] = await Promise.all([
            config.get("daily.attempts"),
            config.get("daily.rewards"),
            config.get("daily.streak"),
            player ? daily.status(player.id, day, since(day)) : Promise.resolve(null),
        ]);
        const { attempts, ...speed } = rules;
        const result = snap?.result ?? null;
        const run = streakRun(snap?.days ?? [], day);
        return {
            day,
            number,
            resetsAt,
            puzzle: describe(puzzle),
            rewards: { attempts: attempts.slice(0, max), ...speed },
            streak: {
                current: run,
                solvedToday: result?.solved ?? false,
                timeline: timelineFor(timeline, run, result?.solved ?? false),
            },
            ...progress(result, max),
        };
    }

    async function dailyHub(player: Player | null) {
        const { day, number, puzzle, resetsAt } = await today();
        const [max, rules, timeline, size] = await Promise.all([
            config.get("daily.attempts"),
            config.get("daily.rewards"),
            config.get("daily.streak"),
            config.get("daily.leaderboardSize"),
        ]);
        const [snap, board, standing] = await Promise.all([
            player ? daily.status(player.id, day, since(day)) : Promise.resolve(null),
            publicBoard(day, size),
            player ? daily.standing(player.id, day) : Promise.resolve(null),
        ]);
        const { attempts, ...speed } = rules;
        const result = snap?.result ?? null;
        const run = streakRun(snap?.days ?? [], day);
        return {
            daily: {
                day,
                number,
                resetsAt,
                puzzle: describe(puzzle),
                rewards: { attempts: attempts.slice(0, max), ...speed },
                streak: {
                    current: run,
                    solvedToday: result?.solved ?? false,
                    timeline: timelineFor(timeline, run, result?.solved ?? false),
                },
                ...progress(result, max),
            },
            leaderboard: boardBody(day, board.rows, board.solvers, standing, player),
        };
    }

    async function payDaily(player: Player, day: string, session: PuzzleSession) {
        const { startedAt, moves } = session;
        const [rules, timeline, snap] = await Promise.all([
            config.get("daily.rewards"),
            config.get("daily.streak"),
            daily.status(player.id, day, since(day)),
        ]);
        const attempt = Math.max(session.attempt ?? 1, snap.result?.attempts ?? 1);
        const ms = now() - startedAt;
        const run = streakRun([day, ...snap.days], day);
        const earned = solveReward(rules, timeline, { attempt, ms, run });
        const reward = player.emailVerified ? earned : withheld(earned);
        const paid = await daily.recordSolve(player.id, day, { attempt, ms, line: moves, reward });
        if (paid) {
            void boardCache?.invalidate(day);
            await deps.onDailySolved?.(player.id, day).catch(() => undefined);
        }
        return paid ? reward : null;
    }

    async function liveDaily(player: Player, day: string) {
        const id = await sessions.latestDaily(player.id, day);
        const session = id ? await sessions.get(id) : null;
        const live = session?.playerId === player.id && session.day === day;
        return live && session.status === "playing" ? session : null;
    }

    async function startDaily(player: Player) {
        const { puzzle, day } = await today();
        const live = await liveDaily(player, day);
        if (live) return sessionBody(puzzle, live, null);
        const attempt = await daily.startAttempt(
            player.id,
            day,
            await config.get("daily.attempts")
        );
        if (attempt === null)
            throw AppError.conflict("You've used today's attempts. A new deal comes tomorrow");
        const session = newSession(puzzle, {
            id: crypto.randomUUID(),
            playerId: player.id,
            day,
            attempt,
            startedAt: now(),
        });
        if (!(await sessions.create(session))) throw AppError.conflict("Try starting again");
        await sessions.setLatestDaily(player.id, day, session.id);
        return sessionBody(puzzle, session, null);
    }

    async function start(player: Player, input: StartInput) {
        if (input.kind === "daily") return startDaily(player);
        const puzzle = TUTORIAL.find((p) => p.id === input.lessonId);
        if (!puzzle) throw AppError.notFound("There's no lesson with that name");
        const session = newSession(puzzle, {
            id: crypto.randomUUID(),
            playerId: player.id,
            day: null,
            attempt: null,
            startedAt: now(),
        });
        if (!(await sessions.create(session))) throw AppError.conflict("Try starting again");
        return sessionBody(puzzle, session, null);
    }

    async function move(
        player: Player,
        sessionId: string,
        intent: Intent
    ): Promise<
        | ReturnType<typeof sessionBody>
        | {
              error: EngineError;
          }
    > {
        const session = await sessions.get(sessionId);
        if (session?.playerId !== player.id)
            throw AppError.notFound("That puzzle has ended; start it again");
        const puzzle = await puzzleFor(session);
        const result = playMove(puzzle, session, intent);
        if (!result.ok) return { error: result.error };
        if (!(await sessions.save(result.session)))
            throw AppError.conflict("That move was already played");
        const { status, day } = result.session;
        const reward =
            status === "solved" && day ? await payDaily(player, day, result.session) : null;
        return sessionBody(
            puzzle,
            result.session,
            { before: session.state, events: result.events },
            reward
        );
    }

    async function leaderboard(player: Player | null) {
        const { day } = await today();
        const size = await config.get("daily.leaderboardSize");
        const [board, standing] = await Promise.all([
            publicBoard(day, size),
            player ? daily.standing(player.id, day) : Promise.resolve(null),
        ]);
        return boardBody(day, board.rows, board.solvers, standing, player);
    }

    return {
        lessons: () => TUTORIAL.map(describe),
        dailyStatus,
        dailyHub,
        start,
        move,
        leaderboard,
    };
}

export type PuzzleService = ReturnType<typeof createPuzzleService>;
