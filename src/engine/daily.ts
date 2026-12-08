import { seedRng } from "./rng";
import { projectView } from "./view";
import { createMatch } from "./setup";
import { actingSeat } from "./simulate";
import { listLegalIntents } from "./legal";
import { apply, applySystem } from "./apply";
import { chooseIntent } from "./bots/choose";
import type { Intent, GameState, MatchSettings } from "./types";

const MAX_MOVES = 3000;

export interface DailyCandidate {
    start: GameState;
    seat: number;
    line: Intent[];
}

export function simulateDailyCandidate(
    seed: string,
    options: {
        seats: number;
        settings: MatchSettings;
    }
): DailyCandidate | null {
    const seats = Array.from({ length: options.seats }, (_, i) => ({
        playerId: `bot-${i}`,
        isBot: true,
    }));
    let state = createMatch({ matchId: seed, seed, seats, settings: options.settings }).state;
    let rng = seedRng(`${seed}:bots`);
    let start = state;
    let line: Intent[] = [];
    for (let moves = 0; moves < MAX_MOVES && state.phase !== "finished"; moves++) {
        if (state.turn.number !== start.turn.number) {
            start = state;
            line = [];
        }
        const seat = actingSeat(state);
        const [intent, next] = chooseIntent(
            "shark",
            projectView(state, seat),
            listLegalIntents(state, seat),
            rng
        );
        rng = next;
        const result = intent
            ? apply(state, seat, intent)
            : applySystem(state, { kind: "timeout" });
        if (!result.ok) return null;
        if (intent && seat === start.turn.seat) line.push(intent);
        state = result.state;
    }
    const winner = state.result?.reason === "goal" ? state.result.winnerSeats[0] : undefined;
    if (winner === undefined || winner !== start.turn.seat) return null;
    return { start, seat: winner, line };
}
