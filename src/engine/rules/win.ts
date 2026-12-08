import { emit, type Draft } from "../draft";
import { bankTotal, tableValue, completeDistricts } from "../sets";
import type { GameState, MatchResult, PlayerState } from "../types";

const meetsGoal = (state: GameState, owner: PlayerState) =>
    completeDistricts(owner) >= state.settings.setsToWin &&
    bankTotal(owner) >= state.settings.cashToWin;

function standings(state: GameState): MatchResult["standings"] {
    return state.players
        .map((p) => ({
            seat: p.seat,
            netWorth: bankTotal(p) + tableValue(p),
            completeSets: completeDistricts(p),
            bank: bankTotal(p),
        }))
        .sort(
            (a, b) => b.netWorth - a.netWorth || b.completeSets - a.completeSets || b.bank - a.bank
        );
}

function withTeammates(state: GameState, seats: number[]) {
    const teams = state.settings.teams;
    if (!teams) return seats;
    const winning = new Set(seats.map((seat) => teams[seat]));
    return state.players.map((p) => p.seat).filter((seat) => winning.has(teams[seat]));
}

function finish(draft: Draft, winners: number[], reason: MatchResult["reason"]) {
    const { state } = draft;
    const result: MatchResult = {
        winnerSeats: withTeammates(state, winners),
        reason,
        standings: standings(state),
    };
    state.phase = "finished";
    state.pending = null;
    state.result = result;
    emit(draft, { type: "match.won", result });
}

export function checkGoal(draft: Draft, preferredSeat: number) {
    const { state } = draft;
    if (state.phase === "finished") return;
    const reached = state.players.filter((p) => meetsGoal(state, p)).map((p) => p.seat);
    if (reached.length === 0) return;
    const winner = reached.includes(preferredSeat) ? preferredSeat : (reached[0] ?? preferredSeat);
    finish(draft, [winner], "goal");
}

export function finishOnTime(draft: Draft) {
    const ranked = standings(draft.state);
    const best = ranked[0];
    if (!best) return;
    const tied = ranked.filter(
        (s) =>
            s.netWorth === best.netWorth &&
            s.completeSets === best.completeSets &&
            s.bank === best.bank
    );
    finish(
        draft,
        tied.map((s) => s.seat),
        "timeUp"
    );
}
