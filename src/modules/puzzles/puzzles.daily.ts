import type { Logger } from "@/lib/logger";
import { DAY_MS, dayOf } from "@/lib/time";
import type { Puzzle } from "./puzzles.types";
import { newSession, playMove } from "./puzzles.play";
import { castMember } from "@/modules/players/bot-cast";
import type { DailyPuzzleRepository } from "@/modules/puzzles/repository/puzzles";
import {
    cardById,
    simulateDailyCandidate,
    type Intent,
    type MatchSettings,
    type DailyCandidate,
} from "@/engine";

const SETTINGS: MatchSettings = { setsToWin: 3, cashToWin: 15, timeLimitMs: null, teams: null };

const SEATS = 3;

const CANDIDATES = 200;

const CACHE_DAYS = 4;

const POLL_MS = 250;

const CAST = [castMember("Max"), castMember("Rio"), castMember("Juno")];

const interesting = (line: readonly Intent[]) =>
    line.length >= 2 && line.some((i) => i.kind === "action" || i.kind === "rent");

function firstStep(line: readonly Intent[]) {
    const first = line.find((i) => "cardId" in i);
    if (!first || !("cardId" in first)) return "Look at every card before you play.";
    const verb = first.kind === "bank" ? "banking" : first.kind === "lay" ? "laying" : "playing";
    return `Start by ${verb} ${cardById(first.cardId).name}.`;
}

function toPuzzle(day: string, found: DailyCandidate): Puzzle {
    const others = CAST.slice();
    return {
        id: `daily-${day}`,
        kind: "daily",
        title: "Today's deal",
        brief: "You need 3 complete sets and 15M in the bank. Find the line that wins before your turn ends.",
        goal: { kind: "win" },
        hints: [`It can be done in ${found.line.length} moves or fewer.`, firstStep(found.line)],
        seat: found.seat,
        seats: found.start.players.map((p) =>
            p.seat === found.seat
                ? { name: "You", image: null }
                : (others.shift() ?? { name: "Rival", image: null })
        ),
        state: structuredClone(found.start),
    };
}

function solves(puzzle: Puzzle, line: readonly Intent[]) {
    let session = newSession(puzzle, {
        id: "verify",
        playerId: "verify",
        day: null,
        attempt: null,
        startedAt: 0,
    });
    for (const intent of line) {
        const result = playMove(puzzle, session, intent);
        if (!result.ok) return false;
        session = result.session;
        if (session.status !== "playing") break;
    }
    return session.status === "solved";
}

const yieldToLoop = () =>
    new Promise<void>((resolve) => {
        setImmediate(resolve);
    });

export async function buildDailyPuzzle(day: string): Promise<Puzzle | null> {
    for (let i = 0; i < CANDIDATES; i++) {
        await yieldToLoop();
        const found = simulateDailyCandidate(`daily:${day}:${i}`, {
            seats: SEATS,
            settings: SETTINGS,
        });
        if (!found || !interesting(found.line)) continue;
        const puzzle = toPuzzle(day, found);
        if (solves(puzzle, found.line)) return puzzle;
    }
    return null;
}

interface DailyPuzzleDeps {
    repository: DailyPuzzleRepository;
    logger: Logger;
    build?: (day: string) => Promise<Puzzle | null>;
    waitMs?: number;
}

export function createDailyPuzzles(deps: DailyPuzzleDeps) {
    const { repository, logger, build = buildDailyPuzzle, waitMs = 15000 } = deps;
    const cache = new Map<string, Promise<Puzzle | null>>();

    async function buildLocked(day: string, token: string) {
        try {
            const stored = await repository.get(day);
            if (stored) return stored.puzzle;
            const puzzle = await build(day);
            await repository.put(day, puzzle);
            return puzzle;
        } finally {
            await repository.unlock(day, token);
        }
    }

    async function load(day: string): Promise<Puzzle | null> {
        const deadline = Date.now() + waitMs;
        for (;;) {
            const stored = await repository.get(day);
            if (stored) return stored.puzzle;
            const token = await repository.lock(day);
            if (token) return buildLocked(day, token);
            if (Date.now() >= deadline) return build(day);
            await Bun.sleep(POLL_MS);
        }
    }

    function get(day: string): Promise<Puzzle | null> {
        const cached = cache.get(day);
        if (cached) return cached;
        const pending = load(day).catch((error: unknown) => {
            const message = error instanceof Error ? error.message : "unknown error";
            logger.warn({ day, err: { message } }, "Shared Daily Deal unavailable; building here");
            return build(day);
        });
        cache.set(day, pending);
        void pending.catch(() => cache.delete(day));
        for (const key of [...cache.keys()].slice(0, -CACHE_DAYS)) cache.delete(key);
        return pending;
    }

    return {
        get,
        async warm(at = Date.now()) {
            await get(dayOf(at));
            await get(dayOf(at + DAY_MS));
        },
    };
}

export type DailyPuzzles = ReturnType<typeof createDailyPuzzles>;
