import type { Puzzle, GuideStep, PuzzleGoal, PuzzleStatus, PuzzleSession } from "./puzzles.types";
import {
    apply,
    seedRng,
    bankTotal,
    applySystem,
    projectView,
    chooseIntent,
    filterEvents,
    trackMoments,
    listLegalIntents,
    listPlayerIntents,
    newMomentTracker,
    completeDistricts,
    type Intent,
    type GameState,
    type EngineEvent,
    type EngineError,
} from "@/engine";

const MAX_REPLIES = 40;

function goalMet(goal: PuzzleGoal, session: PuzzleSession, seat: number) {
    const me = session.state.players[seat];
    if (!me) return false;
    switch (goal.kind) {
        case "win":
            return session.state.result?.winnerSeats.includes(seat) ?? false;
        case "collect":
            return session.progress.collected >= goal.amount;
        case "completeSets":
            return completeDistricts(me) >= goal.count;
        case "bank":
            return bankTotal(me) >= goal.amount;
        case "steal":
            return session.progress.stolen > 0;
    }
}

function statusOf(puzzle: Puzzle, session: PuzzleSession): PuzzleStatus {
    if (goalMet(puzzle.goal, session, puzzle.seat)) return "solved";
    const { state } = session;
    const turnOver = state.phase === "finished" || state.turn.seat !== puzzle.seat;
    return turnOver ? "failed" : "playing";
}

function replyingSeat(state: GameState, seat: number) {
    if (state.phase !== "pending" || state.turn.seat !== seat) return null;
    const waiting = state.players.find(
        (p) => p.seat !== seat && projectView(state, p.seat).prompts.length > 0
    );
    return waiting?.seat ?? null;
}

function botReplies(puzzleId: string, start: GameState, seat: number) {
    let state = start;
    const events: EngineEvent[] = [];
    for (let i = 0; i < MAX_REPLIES; i++) {
        const replier = replyingSeat(state, seat);
        if (replier === null) break;
        const [intent] = chooseIntent(
            "normal",
            projectView(state, replier),
            listLegalIntents(state, replier),
            seedRng(`${puzzleId}:${state.seq}`)
        );
        const result = intent
            ? apply(state, replier, intent)
            : applySystem(state, { kind: "timeout" });
        if (!result.ok) break;
        events.push(...result.events);
        state = result.state;
    }
    return { state, events };
}

function progressAfter(session: PuzzleSession, events: readonly EngineEvent[], seat: number) {
    const progress = { ...session.progress };
    for (const event of events) {
        if (event.type === "payment.made" && event.to === seat) progress.collected += event.amount;
        if (event.type === "cards.taken" && event.to === seat) progress.stolen += 1;
        if (event.type === "cards.swapped" && event.seatA === seat) progress.stolen += 1;
    }
    return progress;
}

export function newSession(
    puzzle: Puzzle,
    init: Pick<PuzzleSession, "id" | "playerId" | "day" | "attempt" | "startedAt">
): PuzzleSession {
    return {
        ...init,
        version: 1,
        puzzleId: puzzle.id,
        kind: puzzle.kind,
        state: structuredClone(puzzle.state),
        status: "playing",
        moves: [],
        progress: { collected: 0, stolen: 0 },
    };
}

export type MoveResult =
    | {
          ok: true;
          session: PuzzleSession;
          events: EngineEvent[];
      }
    | {
          ok: false;
          error: EngineError;
      };

export function playMove(puzzle: Puzzle, session: PuzzleSession, intent: Intent): MoveResult {
    if (session.status !== "playing")
        return { ok: false, error: { code: "MATCH_FINISHED", message: "This puzzle is over" } };
    const result = apply(session.state, puzzle.seat, intent);
    if (!result.ok) return result;
    const replies = botReplies(puzzle.id, result.state, puzzle.seat);
    const events = [...result.events, ...replies.events];
    const next: PuzzleSession = {
        ...session,
        version: session.version + 1,
        state: replies.state,
        moves: [...session.moves, intent.kind],
        progress: progressAfter(session, events, puzzle.seat),
    };
    next.status = statusOf(puzzle, next);
    return { ok: true, session: next, events };
}

export function puzzlePayload(
    puzzle: Puzzle,
    session: PuzzleSession,
    batch: {
        before: GameState;
        events: EngineEvent[];
    } | null
) {
    const { state } = session;
    const moments = batch
        ? trackMoments(newMomentTracker(batch.before), batch.before, batch.events, state).moments
        : [];
    return {
        type: "game.state" as const,
        matchId: session.id,
        view: projectView(state, puzzle.seat),
        legal: session.status === "playing" ? listPlayerIntents(state, puzzle.seat) : [],
        events: filterEvents(batch?.events ?? [], puzzle.seat),
        moments,
        seats: puzzle.seats.map((seat, index) => ({
            seat: index,
            playerId: state.players[index]?.playerId ?? null,
            name: seat.name,
            image: seat.image,
            isBot: index !== puzzle.seat,
            away: false,
            connected: true,
        })),
        startedAt: session.startedAt,
        deadlines: { turnEndsAt: null, promptEndsAt: null, clockEndsAt: null },
    };
}

const intentKey = (intent: Intent) =>
    JSON.stringify(
        Object.entries(intent)
            .filter(([, value]) => value !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))
    );

export function guideFor(puzzle: Puzzle, session: PuzzleSession) {
    const steps: readonly GuideStep[] = puzzle.steps ?? [];
    if (session.status !== "playing" || steps.length === 0) return null;
    const legal = new Set(listLegalIntents(session.state, puzzle.seat).map(intentKey));
    const index = steps.findIndex((step) => legal.has(intentKey(step.intent)));
    const step = steps[index];
    return step
        ? { intent: step.intent, say: step.say, step: index + 1, steps: steps.length }
        : null;
}
