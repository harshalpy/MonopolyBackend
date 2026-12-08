import { projectView } from "./view";
import { createMatch } from "./setup";
import { CARDS } from "./catalogue/cards";
import { listLegalIntents } from "./legal";
import { apply, applySystem } from "./apply";
import { seedRng, type RngState } from "./rng";
import type { GameState, MatchSettings } from "./types";
import { chooseIntent, type BotLevel } from "./bots/choose";

function cardLocations(state: GameState) {
    const tables = state.players.flatMap((p) => [
        ...p.hand,
        ...p.bank,
        ...p.sets.flatMap((s) => [...s.cards.map((c) => c.cardId), s.storefront, s.skyscraper]),
    ]);
    return [...state.deck, ...state.discard, ...tables].filter((id): id is string => id !== null);
}

export function invariantProblems(state: GameState): string[] {
    const ids = cardLocations(state);
    const problems: string[] = [];
    if (ids.length !== CARDS.length || new Set(ids).size !== CARDS.length) {
        problems.push(
            `card count ${ids.length} (unique ${new Set(ids).size}) instead of ${CARDS.length}`
        );
    }
    if ((state.phase === "pending") !== (state.pending !== null))
        problems.push("phase and pending disagree");
    if (state.phase === "finished" && !state.result) problems.push("finished without a result");
    return problems;
}

export function actingSeat(state: GameState) {
    if (state.phase !== "pending") return state.turn.seat;
    const seat = state.players.find((p) => projectView(state, p.seat).prompts.length > 0)?.seat;
    return seat ?? state.turn.seat;
}

export interface SimulationOptions {
    seed: string;
    seats: number;
    levels: readonly BotLevel[];
    settings: MatchSettings;
    clockMoves: number;
}

export interface SimulationResult {
    state: GameState;
    moves: number;
    problems: string[];
}

export function simulateMatch(options: SimulationOptions): SimulationResult {
    const seats = Array.from({ length: options.seats }, (_, i) => ({
        playerId: `bot-${i}`,
        isBot: true,
    }));
    let state = createMatch({
        matchId: options.seed,
        seed: options.seed,
        seats,
        settings: options.settings,
    }).state;
    let rng: RngState = seedRng(`${options.seed}:bots`);
    let moves = 0;
    const problems = invariantProblems(state);
    while (state.phase !== "finished" && problems.length === 0) {
        if (moves >= options.clockMoves) {
            const ended = applySystem(state, { kind: "timeUp" });
            if (ended.ok) state = ended.state;
            break;
        }
        const seat = actingSeat(state);
        const level = options.levels[seat % options.levels.length] ?? "normal";
        const [intent, next] = chooseIntent(
            level,
            projectView(state, seat),
            listLegalIntents(state, seat),
            rng
        );
        rng = next;
        const result = intent
            ? apply(state, seat, intent)
            : applySystem(state, { kind: "timeout" });
        const fallback = result.ok ? result : applySystem(state, { kind: "timeout" });
        if (!fallback.ok) {
            problems.push(`stuck: ${fallback.error.code}`);
            break;
        }
        if (fallback.state.seq < state.seq) problems.push("seq went backwards");
        state = fallback.state;
        problems.push(...invariantProblems(state));
        moves += 1;
    }
    return { state, moves, problems };
}
