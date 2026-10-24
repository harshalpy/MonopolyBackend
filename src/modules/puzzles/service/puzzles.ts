import { AppError } from "@/lib/errors";
import type { Intent, EngineError } from "@/engine";
import type { Player } from "@/modules/players/player";
import { DAY_MS, dayOf, nextUtcMidnight } from "@/lib/time";
import { TUTORIAL } from "@/modules/puzzles/puzzles.lessons";
import type { DailyPuzzles } from "@/modules/puzzles/puzzles.daily";
import type { ConfigService } from "@/modules/config/service/config";
import type { Puzzle, PuzzleSession } from "@/modules/puzzles/puzzles.types";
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
    const { sessions, daily, dailyPuzzles, config, now = Date.now } = deps;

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

    async function streakOf(player: Player | null, day: string, solvedToday: boolean) {
        const [timeline, days] = await Promise.all([
            config.get("daily.streak"),
            player ? daily.solvedDays(player.id, since(day)) : Promise.resolve([]),
        ]);
        const current = streakRun(days, day);
        return { current, solvedToday, timeline: timelineFor(timeline, current, solvedToday) };
    }

    async function dailyStatus(player: Player | null) {
        const { day, number, puzzle, resetsAt } = await today();
        const [max, rules, result] = await Promise.all([
            config.get("daily.attempts"),
            config.get("daily.rewards"),
            player ? daily.get(player.id, day) : Promise.resolve(null),
        ]);
        const { attempts, ...speed } = rules;
        return {
            day,
            number,
            resetsAt,
            puzzle: describe(puzzle),
            rewards: { attempts: attempts.slice(0, max), ...speed },
            streak: await streakOf(player, day, result?.solved ?? false),
            ...progress(result, max),
        };
    }

    async function payDaily(player: Player, day: string, session: PuzzleSession) {
        const { startedAt, moves } = session;
        const [rules, timeline, days, result] = await Promise.all([
            config.get("daily.rewards"),
            config.get("daily.streak"),
            daily.solvedDays(player.id, since(day)),
            daily.get(player.id, day),
        ]);
        const attempt = Math.max(session.attempt ?? 1, result?.attempts ?? 1);
        const ms = now() - startedAt;
        const run = streakRun([day, ...days], day);
        const earned = solveReward(rules, timeline, { attempt, ms, run });
        const reward = player.emailVerified ? earned : withheld(earned);
        const paid = await daily.recordSolve(player.id, day, { attempt, ms, line: moves, reward });
        if (paid) await deps.onDailySolved?.(player.id, day).catch(() => undefined);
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
        const [rows, solvers, standing] = await Promise.all([
            config.get("daily.leaderboardSize").then((size) => daily.leaderboard(day, size)),
            daily.solvers(day),
            player ? daily.standing(player.id, day) : Promise.resolve(null),
        ]);
        const entries = rows.map(({ userId, ...entry }, i) => ({
            ...entry,
            rank: i + 1,
            you: userId === player?.id,
        }));
        const inTop = entries.some((e) => e.you);
        const me = standing && !inTop ? { ...omitUser(standing), you: true } : null;
        return { day, solvers, entries, me };
    }

    return {
        lessons: () => TUTORIAL.map(describe),
        dailyStatus,
        start,
        move,
        leaderboard,
    };
}

export type PuzzleService = ReturnType<typeof createPuzzleService>;
