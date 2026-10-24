import { expect } from "bun:test";
import { invariantProblems } from "@/engine/simulate";
import type { GameState, ApplyResult, MatchSettings } from "@/engine/types";
import { buildScenario, type ScenarioSeat, type ScenarioOptions } from "@/engine/scenario";

export const SOLO: MatchSettings = { setsToWin: 3, cashToWin: 15, timeLimitMs: null, teams: null };

export const scenario = (
    seats: ScenarioSeat[],
    options: Omit<ScenarioOptions, "settings"> & {
        settings?: MatchSettings;
    } = {}
) => buildScenario(seats, { ...options, settings: options.settings ?? SOLO });

export function ok(result: ApplyResult) {
    if (!result.ok)
        throw new Error(`Expected success, got ${result.error.code}: ${result.error.message}`);
    expect(invariantProblems(result.state)).toEqual([]);
    return result;
}

export function rejected(result: ApplyResult) {
    if (result.ok) throw new Error("Expected the intent to be rejected");
    return result.error.code;
}

export function setAt(state: GameState, seat: number, index: number) {
    const set = state.players[seat]?.sets[index];
    if (!set) throw new Error(`Seat ${seat} has no set ${index}`);
    return set;
}
