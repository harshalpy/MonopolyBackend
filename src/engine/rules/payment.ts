import type { CardId, PlayerState } from "../types";
import { emit, fail, player, type Draft } from "../draft";
import { isComplete, removePlaced, placeProperty } from "../sets";
import { cardById, isSpectrum, cardValue } from "../catalogue/cards";

export function payableCards(owner: PlayerState): CardId[] {
    const table = owner.sets.flatMap((set) => set.cards.map((c) => c.cardId));
    return [...owner.bank, ...table.filter((id) => !isSpectrum(cardById(id)))];
}

const sum = (ids: readonly CardId[]) => ids.reduce((total, id) => total + cardValue(id), 0);

interface CoverRank {
    complete: number;
    properties: number;
    overpay: number;
    cards: number;
}

const worse = (a: CoverRank, b: CoverRank) =>
    a.complete !== b.complete
        ? a.complete > b.complete
        : a.properties !== b.properties
          ? a.properties > b.properties
          : a.overpay !== b.overpay
            ? a.overpay > b.overpay
            : a.cards > b.cards;

interface CoverNode {
    rank: CoverRank;
    cards: CardId[];
}

function coverReachable(
    cards: readonly CardId[],
    bank: ReadonlySet<CardId>,
    complete: ReadonlySet<CardId>
): Map<number, CoverNode> {
    const best = new Map<number, CoverNode>([
        [0, { rank: { complete: 0, properties: 0, overpay: 0, cards: 0 }, cards: [] }],
    ]);
    for (const id of cards) {
        const value = cardValue(id);
        const prop = bank.has(id) ? 0 : 1;
        const full = complete.has(id) ? 1 : 0;
        for (const [total, node] of [...best.entries()]) {
            const next = total + value;
            const rank: CoverRank = {
                complete: node.rank.complete + full,
                properties: node.rank.properties + prop,
                overpay: 0,
                cards: node.rank.cards + 1,
            };
            const seen = best.get(next);
            if (seen && !worse(seen.rank, rank)) continue;
            best.set(next, { rank, cards: [...node.cards, id] });
        }
    }
    return best;
}

function pickCover(best: Map<number, CoverNode>, due: number): CardId[] | undefined {
    let pick: CardId[] | undefined;
    let pickRank: CoverRank | undefined;
    for (const [total, node] of best) {
        if (total < due) continue;
        const rank = { ...node.rank, overpay: total - due };
        if (!pickRank || worse(pickRank, rank)) {
            pick = node.cards;
            pickRank = rank;
        }
    }
    return pick;
}

function bestCover(
    pool: readonly CardId[],
    due: number,
    bank: ReadonlySet<CardId>,
    complete: ReadonlySet<CardId>
): CardId[] | null {
    const cards = pool.filter((id) => cardValue(id) > 0);
    if (sum(cards) < due) return null;
    return pickCover(coverReachable(cards, bank, complete), due) ?? null;
}

const valuedBank = (owner: PlayerState) => owner.bank.filter((id) => cardValue(id) > 0);

/** Bank cash first; properties only after the bank can't cover the bill alone. */
export function suggestPayment(owner: PlayerState, due: number): CardId[] {
    if (due <= 0) return [];
    const all = payableCards(owner);
    if (sum(all) <= due) return all;
    const bankIds = valuedBank(owner);
    const bank = new Set(owner.bank);
    const complete = new Set(
        owner.sets.filter(isComplete).flatMap((s) => s.cards.map((c) => c.cardId))
    );
    const bankSum = sum(bankIds);
    if (bankSum >= due) return bestCover(bankIds, due, bank, complete) ?? bankIds;
    const table = all.filter((id) => !bank.has(id));
    const props = bestCover(table, due - bankSum, bank, complete);
    return props ? [...bankIds, ...props] : all;
}

export function validatePayment(owner: PlayerState, cardIds: CardId[], due: number) {
    const payable = payableCards(owner);
    if (new Set(cardIds).size !== cardIds.length || cardIds.some((id) => !payable.includes(id))) {
        fail("CARD_NOT_ON_TABLE", "Pay only with cards from your bank or table");
    }
    const bankIds = valuedBank(owner);
    const bank = new Set(owner.bank);
    const fromTable = cardIds.filter((id) => !bank.has(id));
    if (fromTable.length > 0) {
        if (sum(bankIds) >= due) {
            fail("BANK_FIRST", "Pay from your bank before using properties");
        }
        if (bankIds.some((id) => !cardIds.includes(id))) {
            fail("BANK_FIRST", "Spend your bank before paying with properties");
        }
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
