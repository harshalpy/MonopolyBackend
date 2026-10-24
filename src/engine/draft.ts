import type { CardId, GameState, EngineEvent, PlayerState, EngineErrorCode } from "./types";

export class RuleFailure extends Error {
    readonly code: EngineErrorCode;

    constructor(code: EngineErrorCode, message: string) {
        super(message);
        this.name = "RuleFailure";
        this.code = code;
    }
}

export function fail(code: EngineErrorCode, message: string): never {
    throw new RuleFailure(code, message);
}

export interface Draft {
    state: GameState;
    events: EngineEvent[];
}

export function emit(draft: Draft, event: EngineEvent) {
    draft.events.push(event);
    draft.state.seq += 1;
}

export function player(draft: Draft, seat: number): PlayerState {
    const found = draft.state.players[seat];
    if (!found) fail("ILLEGAL_TARGET", `Seat ${seat} doesn't exist`);
    return found;
}

export function newId(draft: Draft, prefix: string) {
    draft.state.nextId += 1;
    return `${prefix}-${draft.state.nextId}`;
}

export function takeFromHand(owner: PlayerState, cardId: CardId) {
    const index = owner.hand.indexOf(cardId);
    if (index === -1) fail("CARD_NOT_IN_HAND", `${cardId} isn't in your hand`);
    owner.hand.splice(index, 1);
}

export function isTeammate(state: GameState, a: number, b: number) {
    const teams = state.settings.teams;
    return a !== b && teams !== null && teams[a] === teams[b];
}

export function opponents(state: GameState, seat: number) {
    return state.players
        .map((p) => p.seat)
        .filter((other) => other !== seat && !isTeammate(state, seat, other));
}
