import { RULES } from "../config";
import type { CardId } from "../types";
import { shuffle, pickIndex } from "../rng";
import { fail, emit, player, type Draft } from "../draft";

export function draw(draft: Draft, seat: number, count: number) {
    const { state } = draft;
    const drawn: CardId[] = [];
    for (let i = 0; i < count; i++) {
        if (state.deck.length === 0 && state.discard.length > 0) {
            const [deck, rng] = shuffle(state.discard, state.rng);
            state.deck = deck;
            state.discard = [];
            state.rng = rng;
            emit(draft, { type: "deck.reshuffled", count: deck.length });
        }
        const card = state.deck.shift();
        if (card === undefined) break;
        drawn.push(card);
    }
    player(draft, seat).hand.push(...drawn);
    emit(draft, { type: "cards.drawn", seat, count: drawn.length, cardIds: drawn });
}

export function startTurn(draft: Draft, seat: number) {
    const { state } = draft;
    state.turn = { seat, playsUsed: 0, number: state.turn.number + 1 };
    state.phase = "playing";
    emit(draft, { type: "turn.started", seat, turn: state.turn.number });
    const empty = player(draft, seat).hand.length === 0;
    draw(draft, seat, empty ? RULES.drawWhenEmpty : RULES.drawPerTurn);
}

function passTurn(draft: Draft) {
    const { state } = draft;
    emit(draft, { type: "turn.ended", seat: state.turn.seat });
    startTurn(draft, (state.turn.seat + 1) % state.players.length);
}

export function endTurn(draft: Draft) {
    const current = player(draft, draft.state.turn.seat);
    if (current.hand.length > RULES.handLimit) {
        draft.state.phase = "discarding";
        emit(draft, {
            type: "discard.required",
            seat: current.seat,
            count: current.hand.length - RULES.handLimit,
        });
        return;
    }
    passTurn(draft);
}

export function endTurnWhenOutOfPlays(draft: Draft) {
    const { state } = draft;
    if (state.phase !== "playing" || state.turn.playsUsed < RULES.playsPerTurn) return;
    emit(draft, { type: "turn.outOfPlays", seat: state.turn.seat });
    endTurn(draft);
}

export function discard(draft: Draft, seat: number, cardIds: CardId[]) {
    const current = player(draft, seat);
    const excess = current.hand.length - RULES.handLimit;
    if (cardIds.length !== excess || new Set(cardIds).size !== cardIds.length) {
        fail("WRONG_DISCARD_COUNT", `Discard exactly ${excess} card(s)`);
    }
    for (const id of cardIds) {
        if (!current.hand.includes(id)) fail("CARD_NOT_IN_HAND", `${id} isn't in your hand`);
    }
    current.hand = current.hand.filter((id) => !cardIds.includes(id));
    draft.state.discard.push(...cardIds);
    emit(draft, { type: "cards.discarded", seat, cardIds });
    passTurn(draft);
}

export function forceEndTurn(draft: Draft) {
    const { state } = draft;
    const current = player(draft, state.turn.seat);
    const discarded: CardId[] = [];
    while (current.hand.length > RULES.handLimit) {
        const [index, rng] = pickIndex(current.hand.length, state.rng);
        state.rng = rng;
        discarded.push(...current.hand.splice(index, 1));
    }
    if (discarded.length > 0) {
        state.discard.push(...discarded);
        emit(draft, { type: "cards.discarded", seat: current.seat, cardIds: discarded });
    }
    passTurn(draft);
}
