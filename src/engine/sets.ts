import { RULES } from "./config";
import { emit, newId, type Draft } from "./draft";
import { cardById, isSpectrum, cardValue } from "./catalogue/cards";
import { DISTRICTS, setSize, type DistrictId } from "./catalogue/districts";
import type { CardId, PlacedCard, PlayerState, PropertySet } from "./types";

const realCards = (set: PropertySet) => set.cards.filter((c) => !isSpectrum(cardById(c.cardId)));

export function isComplete(set: PropertySet) {
    return set.cards.length >= setSize(set.district) && realCards(set).length > 0;
}

export function rentFor(set: PropertySet) {
    if (realCards(set).length === 0) return 0;
    const ladder = DISTRICTS[set.district].rent;
    const base = ladder[Math.min(set.cards.length, ladder.length) - 1] ?? 0;
    if (!isComplete(set)) return base;
    const storefront = set.storefront ? RULES.storefrontRent : 0;
    const skyscraper = set.skyscraper ? RULES.skyscraperRent : 0;
    return base + storefront + skyscraper;
}

export function completeDistricts(owner: Pick<PlayerState, "sets">) {
    return completeDistrictIds(owner).length;
}

export function completeDistrictIds(owner: Pick<PlayerState, "sets">) {
    return [...new Set(owner.sets.filter(isComplete).map((set) => set.district))];
}

export function bankTotal(owner: Pick<PlayerState, "bank">) {
    return owner.bank.reduce((sum, id) => sum + cardValue(id), 0);
}

export function tableValue(owner: Pick<PlayerState, "sets">) {
    return owner.sets.reduce((sum, set) => {
        const cards = set.cards.reduce((total, c) => total + cardValue(c.cardId), 0);
        const upgrades = [set.storefront, set.skyscraper]
            .filter((id): id is CardId => id !== null)
            .reduce((total, id) => total + cardValue(id), 0);
        return sum + cards + upgrades;
    }, 0);
}

export function canBe(cardId: CardId, district: DistrictId) {
    const card = cardById(cardId);
    if (card.type === "property") return card.district === district;
    if (card.type === "wild") return card.districts.includes(district);
    return false;
}

export function findSet(owner: PlayerState, setId: string) {
    return owner.sets.find((set) => set.id === setId);
}

export function findPlaced(owner: PlayerState, cardId: CardId) {
    for (const set of owner.sets) {
        const placed = set.cards.find((c) => c.cardId === cardId);
        if (placed) return { set, placed };
    }
    return undefined;
}

export function placeProperty(
    draft: Draft,
    owner: PlayerState,
    placed: PlacedCard,
    setId?: string
) {
    const chosen = setId ? findSet(owner, setId) : undefined;
    const target =
        chosen?.district === placed.asDistrict && !isComplete(chosen)
            ? chosen
            : owner.sets.find((set) => set.district === placed.asDistrict && !isComplete(set));
    if (target) {
        target.cards.push(placed);
        return target;
    }
    const created: PropertySet = {
        id: newId(draft, "set"),
        district: placed.asDistrict,
        cards: [placed],
        storefront: null,
        skyscraper: null,
    };
    owner.sets.push(created);
    return created;
}

export function removePlaced(draft: Draft, owner: PlayerState, cardId: CardId) {
    const found = findPlaced(owner, cardId);
    if (!found) return undefined;
    found.set.cards = found.set.cards.filter((c) => c.cardId !== cardId);
    settleSet(draft, owner, found.set);
    return found.placed;
}

function settleSet(draft: Draft, owner: PlayerState, set: PropertySet) {
    if (set.cards.length === 0) {
        owner.sets = owner.sets.filter((s) => s.id !== set.id);
    }
    if (isComplete(set) && set.cards.length > 0) return;
    const returned = [set.storefront, set.skyscraper].filter((id): id is CardId => id !== null);
    if (returned.length === 0) return;
    set.storefront = null;
    set.skyscraper = null;
    owner.bank.push(...returned);
    emit(draft, { type: "upgrades.returned", seat: owner.seat, cardIds: returned });
}
