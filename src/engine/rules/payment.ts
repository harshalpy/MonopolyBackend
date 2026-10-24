import type { CardId, PlayerState } from "../types";
import { emit, fail, player, type Draft } from "../draft";
import { isComplete, removePlaced, placeProperty } from "../sets";
import { cardById, isSpectrum, cardValue } from "../catalogue/cards";

export function payableCards(owner: PlayerState): CardId[] {
    const table = owner.sets.flatMap((set) => set.cards.map((c) => c.cardId));
    return [...owner.bank, ...table.filter((id) => !isSpectrum(cardById(id)))];
}

const sum = (ids: readonly CardId[]) => ids.reduce((total, id) => total + cardValue(id), 0);

function pickCover(pool: CardId[], remaining: number) {
    const sorted = [...pool].sort((a, b) => cardValue(a) - cardValue(b));
    return sorted.find((id) => cardValue(id) >= remaining) ?? sorted.at(-1);
}

export function suggestPayment(owner: PlayerState, due: number): CardId[] {
    if (due <= 0) return [];
    const all = payableCards(owner);
    if (sum(all) <= due) return all;
    const complete = new Set(
        owner.sets.filter(isComplete).flatMap((s) => s.cards.map((c) => c.cardId))
    );
    const tiers = [
        owner.bank,
        all.filter((id) => !owner.bank.includes(id) && !complete.has(id)),
        all.filter((id) => complete.has(id)),
    ];
    const chosen: CardId[] = [];
    for (const tier of tiers) {
        const pool = tier.filter((id) => cardValue(id) > 0);
        while (sum(chosen) < due && pool.length > 0) {
            const pick = pickCover(pool, due - sum(chosen));
            if (pick === undefined) break;
            chosen.push(pick);
            pool.splice(pool.indexOf(pick), 1);
        }
        if (sum(chosen) >= due) break;
    }
    return chosen;
}

export function validatePayment(owner: PlayerState, cardIds: CardId[], due: number) {
    const payable = payableCards(owner);
    if (new Set(cardIds).size !== cardIds.length || cardIds.some((id) => !payable.includes(id))) {
        fail("CARD_NOT_ON_TABLE", "Pay only with cards from your bank or table");
    }
    if (sum(cardIds) < due && cardIds.length < payable.length) {
        fail("INSUFFICIENT_PAYMENT", `That covers ${sum(cardIds)}M of ${due}M`);
    }
}

export function transferCards(draft: Draft, fromSeat: number, toSeat: number, cardIds: CardId[]) {
    const from = player(draft, fromSeat);
    const to = player(draft, toSeat);
    for (const id of cardIds) {
        const bankIndex = from.bank.indexOf(id);
        if (bankIndex !== -1) {
            from.bank.splice(bankIndex, 1);
            to.bank.push(id);
            continue;
        }
        const placed = removePlaced(draft, from, id);
        if (placed) placeProperty(draft, to, placed);
    }
}

interface PaymentMove {
    fromSeat: number;
    toSeat: number;
    cardIds: CardId[];
    due?: number;
}

export function makePayment(draft: Draft, { fromSeat, toSeat, cardIds, due = 0 }: PaymentMove) {
    transferCards(draft, fromSeat, toSeat, cardIds);
    emit(draft, {
        type: "payment.made",
        from: fromSeat,
        to: toSeat,
        cardIds,
        amount: sum(cardIds),
        due,
    });
}
