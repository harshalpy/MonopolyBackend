import { RULES } from "../config";
import type { Intent } from "../types";
import { cardById } from "../catalogue/cards";
import { fail, emit, player, takeFromHand, type Draft } from "../draft";
import { canBe, findPlaced, removePlaced, placeProperty } from "../sets";

export function usePlays(draft: Draft, cost = 1) {
    const { turn } = draft.state;
    if (turn.playsUsed + cost > RULES.playsPerTurn) {
        fail("NO_PLAYS_LEFT", `You have ${RULES.playsPerTurn - turn.playsUsed} play(s) left`);
    }
    turn.playsUsed += cost;
}

export function bank(
    draft: Draft,
    seat: number,
    intent: Extract<
        Intent,
        {
            kind: "bank";
        }
    >
) {
    const card = cardById(intent.cardId);
    if (card.type === "property" || (card.type === "wild" && card.value === 0)) {
        fail("CANNOT_BANK_PROPERTY", "Properties and Spectrum Wilds can never be banked");
    }
    const owner = player(draft, seat);
    takeFromHand(owner, intent.cardId);
    usePlays(draft);
    owner.bank.push(intent.cardId);
    emit(draft, { type: "card.banked", seat, cardId: intent.cardId });
}

export function lay(
    draft: Draft,
    seat: number,
    intent: Extract<
        Intent,
        {
            kind: "lay";
        }
    >
) {
    if (!canBe(intent.cardId, intent.asDistrict)) {
        fail("ILLEGAL_DISTRICT", `That card can't be part of ${intent.asDistrict}`);
    }
    const owner = player(draft, seat);
    takeFromHand(owner, intent.cardId);
    usePlays(draft);
    const set = placeProperty(
        draft,
        owner,
        { cardId: intent.cardId, asDistrict: intent.asDistrict },
        intent.setId
    );
    emit(draft, {
        type: "property.laid",
        seat,
        cardId: intent.cardId,
        setId: set.id,
        asDistrict: intent.asDistrict,
    });
}

export function moveWild(
    draft: Draft,
    seat: number,
    intent: Extract<
        Intent,
        {
            kind: "moveWild";
        }
    >
) {
    const owner = player(draft, seat);
    if (cardById(intent.cardId).type !== "wild" || !findPlaced(owner, intent.cardId)) {
        fail("CARD_NOT_ON_TABLE", "Only your own wild properties can move");
    }
    if (!canBe(intent.cardId, intent.asDistrict)) {
        fail("ILLEGAL_DISTRICT", `That wild can't be part of ${intent.asDistrict}`);
    }
    removePlaced(draft, owner, intent.cardId);
    const set = placeProperty(
        draft,
        owner,
        { cardId: intent.cardId, asDistrict: intent.asDistrict },
        intent.setId
    );
    usePlays(draft);
    emit(draft, {
        type: "wild.moved",
        seat,
        cardId: intent.cardId,
        setId: set.id,
        asDistrict: intent.asDistrict,
    });
}
