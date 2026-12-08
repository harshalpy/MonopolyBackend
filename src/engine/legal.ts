import { RULES } from "./config";
import { rentFor, isComplete } from "./sets";
import { projectView, type SeatView } from "./view";
import { cardValue, cardById } from "./catalogue/cards";
import { upgradeKind, upgradeBlocker } from "./rules/placement";
import type { Intent, CardId, GameState, PropertySet } from "./types";
import { DISTRICTS, DISTRICT_IDS, type DistrictId } from "./catalogue/districts";

const opponentsIn = (view: SeatView) =>
    view.players.filter(
        (p) =>
            p.seat !== view.you.seat &&
            (p.team === null || p.team !== view.players[view.you.seat]?.team)
    );

const looseCards = (sets: readonly PropertySet[]) =>
    sets.filter((set) => !isComplete(set)).flatMap((set) => set.cards.map((c) => c.cardId));

function layOptions(view: SeatView, cardId: CardId): Intent[] {
    const card = cardById(cardId);
    if (card.type === "property") return [{ kind: "lay", cardId, asDistrict: card.district }];
    if (card.type !== "wild") return [];
    const mine = new Set(view.players[view.you.seat]?.sets.map((s) => s.district) ?? []);
    const districts: readonly DistrictId[] =
        card.value === 0 ? DISTRICT_IDS.filter((d) => mine.has(d)) : card.districts;
    return districts.map((asDistrict) => ({ kind: "lay", cardId, asDistrict }));
}

function rentOptions(view: SeatView, cardId: CardId, surges: CardId[]): Intent[] {
    const card = cardById(cardId);
    if (card.type !== "rent") return [];
    const mine = view.players[view.you.seat]?.sets ?? [];
    const owned = new Set(mine.filter((s) => rentFor(s) > 0).map((s) => s.district));
    const districts =
        card.districts === "any" ? [...owned] : card.districts.filter((d) => owned.has(d));
    const surgeIds = surges.slice(0, Math.max(0, view.turn.playsLeft - 1));
    return districts.flatMap((district) => {
        const variants = [[], surgeIds.slice(0, 1), surgeIds].filter(
            (ids, i, all) => i === 0 || ids.length > (all[i - 1]?.length ?? 0)
        );
        return variants.flatMap((surgeCardIds): Intent[] =>
            card.districts === "any"
                ? opponentsIn(view).map((p) => ({
                      kind: "rent",
                      cardId,
                      district,
                      targetSeat: p.seat,
                      surgeCardIds,
                  }))
                : [{ kind: "rent", cardId, district, surgeCardIds }]
        );
    });
}

function stealOptions(
    view: SeatView,
    cardId: CardId,
    action: "quickGrab" | "swapMeet" | "hostileTakeover"
): Intent[] {
    const foes = opponentsIn(view);
    if (action === "hostileTakeover") {
        return foes.flatMap((p) =>
            p.sets.filter(isComplete).map((set): Intent => ({
                kind: "action",
                cardId,
                targetSeat: p.seat,
                setId: set.id,
            }))
        );
    }
    const give = looseCards(view.players[view.you.seat]?.sets ?? []);
    return foes.flatMap((p) =>
        looseCards(p.sets).flatMap((targetCardId): Intent[] =>
            action === "quickGrab"
                ? [{ kind: "action", cardId, targetSeat: p.seat, targetCardId }]
                : give.map((giveCardId) => ({
                      kind: "action",
                      cardId,
                      targetSeat: p.seat,
                      targetCardId,
                      giveCardId,
                  }))
        )
    );
}

function upgradeOptions(
    view: SeatView,
    cardId: CardId,
    action: "storefront" | "skyscraper"
): Intent[] {
    return (view.players[view.you.seat]?.sets ?? [])
        .filter((set) => isComplete(set) && DISTRICTS[set.district].upgradable)
        .filter((set) =>
            action === "storefront" ? !set.storefront : set.storefront && !set.skyscraper
        )
        .map((set): Intent => ({ kind: "action", cardId, setId: set.id }));
}

function actionOptions(view: SeatView, cardId: CardId): Intent[] {
    const card = cardById(cardId);
    if (card.type !== "action") return [];
    switch (card.action) {
        case "windfall":
        case "blockParty":
            return [{ kind: "action", cardId }];
        case "collectDues":
            return opponentsIn(view).map((p) => ({ kind: "action", cardId, targetSeat: p.seat }));
        case "quickGrab":
        case "swapMeet":
        case "hostileTakeover":
            return stealOptions(view, cardId, card.action);
        case "storefront":
        case "skyscraper":
            return upgradeOptions(view, cardId, card.action);
        case "veto":
        case "rentSurge":
            return [];
    }
}

const canBank = (cardId: CardId) => {
    const card = cardById(cardId);
    return card.type !== "property" && !(card.type === "wild" && card.value === 0);
};

function placeOptions(view: SeatView): Intent[] {
    const own = view.players[view.you.seat];
    if (!own) return [];
    return [...new Set(own.bank)].flatMap((cardId): Intent[] => {
        const card = cardById(cardId);
        const kind = upgradeKind(cardId);
        if (kind) {
            return own.sets
                .filter((set) => upgradeBlocker(set, kind) === null)
                .map((set) => ({ kind: "place", cardId, setId: set.id }));
        }
        if (card.type !== "wild") return [];
        return card.districts.map((asDistrict) => ({ kind: "place", cardId, asDistrict }));
    });
}

function rearrangeMoves(view: SeatView): Intent[] {
    const own = view.players[view.you.seat];
    if (!own) return [];
    const mine = new Set(own.sets.map((set) => set.district));
    const wilds = own.sets.flatMap((set) =>
        set.cards.flatMap(({ cardId, asDistrict }): Intent[] => {
            const card = cardById(cardId);
            if (card.type !== "wild") return [];
            const districts =
                card.value === 0 ? card.districts.filter((d) => mine.has(d)) : card.districts;
            return districts
                .filter((district) => district !== asDistrict)
                .map((district) => ({ kind: "moveWild", cardId, asDistrict: district }));
        })
    );
    const upgrades = own.sets.flatMap((from) =>
        [from.storefront, from.skyscraper].flatMap((cardId): Intent[] => {
            const kind = cardId ? upgradeKind(cardId) : null;
            if (!cardId || !kind || (kind === "storefront" && from.skyscraper)) return [];
            const toSets = own.sets
                .filter((to) => to.id !== from.id && upgradeBlocker(to, kind) === null)
                .map((to): Intent => ({ kind: "moveUpgrade", cardId, setId: to.id }));
            return [...toSets, { kind: "bankUpgrade", cardId }];
        })
    );
    return [...wilds, ...upgrades];
}

function promptOptions(view: SeatView): Intent[] {
    return view.prompts.flatMap((prompt): Intent[] => {
        if (prompt.kind === "pay") return [{ kind: "pay", cardIds: prompt.suggested }];
        if (prompt.kind === "discard") {
            const cheapest = [...view.you.hand].sort((a, b) => cardValue(a) - cardValue(b));
            return [{ kind: "discard", cardIds: cheapest.slice(0, prompt.count) }];
        }
        const veto = prompt.vetoCardIds[0];
        const accept: Intent = { kind: "respond", targetSeat: prompt.targetSeat };
        return veto ? [accept, { ...accept, vetoCardId: veto }] : [accept];
    });
}

export function legalIntentsFromView(view: SeatView): Intent[] {
    if (view.phase === "finished") return [];
    if (view.phase !== "playing") return promptOptions(view);
    if (view.turn.seat !== view.you.seat) return [];
    const plays: Intent[] = [];
    if (view.turn.playsLeft > 0 && view.turn.playsLeft <= RULES.playsPerTurn) {
        const surges = view.you.hand.filter((id) => id.startsWith("action-rent-surge-"));
        for (const cardId of new Set(view.you.hand)) {
            if (canBank(cardId)) plays.push({ kind: "bank", cardId });
            plays.push(
                ...layOptions(view, cardId),
                ...actionOptions(view, cardId),
                ...rentOptions(view, cardId, surges)
            );
        }
        plays.push(...placeOptions(view), ...rearrangeMoves(view));
    }
    return [...plays, { kind: "endTurn" }];
}

export const listLegalIntents = (state: GameState, seat: number) =>
    legalIntentsFromView(projectView(state, seat));

export function listPlayerIntents(state: GameState, seat: number) {
    return listLegalIntents(state, seat);
}
