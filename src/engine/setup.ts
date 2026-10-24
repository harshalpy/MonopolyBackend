import { RULES } from "./config";
import type { Draft } from "./draft";
import { CARDS } from "./catalogue/cards";
import { draw, startTurn } from "./rules/turn";
import { seedRng, shuffle, pickIndex } from "./rng";
import type { SeatInfo, GameState, EngineEvent, MatchSettings } from "./types";

export interface CreateMatchInput {
    matchId: string;
    seed: string;
    seats: readonly SeatInfo[];
    settings: MatchSettings;
}

export function createMatch({ matchId, seed, seats, settings }: CreateMatchInput) {
    if (seats.length < RULES.minPlayers || seats.length > RULES.maxPlayers) {
        throw new RangeError(`A match needs ${RULES.minPlayers} to ${RULES.maxPlayers} seats`);
    }
    if (settings.teams && settings.teams.length !== seats.length) {
        throw new RangeError("Teams must give every seat a team number");
    }
    const [deck, afterShuffle] = shuffle(
        CARDS.map((card) => card.id),
        seedRng(seed)
    );
    const [firstSeat, rng] = pickIndex(seats.length, afterShuffle);
    const state: GameState = {
        matchId,
        version: 0,
        seq: 0,
        rng,
        settings,
        phase: "playing",
        turn: { seat: firstSeat, playsUsed: 0, number: 0 },
        deck,
        discard: [],
        players: seats.map((seat, index) => ({
            seat: index,
            ...seat,
            hand: [],
            bank: [],
            sets: [],
        })),
        pending: null,
        result: null,
        nextId: 0,
    };
    const draft: Draft = { state, events: [] as EngineEvent[] };
    for (const p of state.players) draw(draft, p.seat, RULES.startingHand);
    startTurn(draft, firstSeat);
    return draft;
}
