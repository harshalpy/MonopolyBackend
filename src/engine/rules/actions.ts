import { draw } from "./turn";
import { RULES } from "../config";
import { usePlays } from "./plays";
import type { Intent } from "../types";
import { openPending } from "./pending";
import { attachUpgrade, type UpgradeKind } from "./placement";
import { cardById, type ActionKind } from "../catalogue/cards";
import { findSet, rentFor, isComplete, findPlaced } from "../sets";
import { fail, emit, player, opponents, isTeammate, takeFromHand, type Draft } from "../draft";

type ActionIntent = Extract<
    Intent,
    {
        kind: "action";
    }
>;

function requireOpponent(draft: Draft, seat: number, target: number | undefined) {
    if (target === undefined || target === seat || isTeammate(draft.state, seat, target)) {
        fail("ILLEGAL_TARGET", "Pick another player who isn't your teammate");
    }
    return player(draft, target).seat;
}

function looseCard(draft: Draft, seat: number, cardId: string | undefined) {
    const found = cardId ? findPlaced(player(draft, seat), cardId) : undefined;
    if (!found || isComplete(found.set) || cardId === undefined) {
        fail("ILLEGAL_TARGET", "Pick a property that isn't in a complete set");
    }
    return cardId;
}

function upgrade(draft: Draft, seat: number, intent: ActionIntent, kind: UpgradeKind) {
    const owner = player(draft, seat);
    const set = attachUpgrade(
        intent.setId ? findSet(owner, intent.setId) : undefined,
        kind,
        intent.cardId
    );
    emit(draft, { type: "set.upgraded", seat, setId: set.id, cardId: intent.cardId });
}

function targetsFor(draft: Draft, seat: number, kind: ActionKind, intent: ActionIntent) {
    if (kind === "blockParty") return opponents(draft.state, seat);
    if (kind === "windfall" || kind === "storefront" || kind === "skyscraper") return [];
    return [requireOpponent(draft, seat, intent.targetSeat)];
}

interface EffectStart {
    seat: number;
    kind: ActionKind;
    intent: ActionIntent;
    targets: number[];
}

function startEffect(draft: Draft, { seat, kind, intent, targets }: EffectStart) {
    const cards = [intent.cardId];
    if (kind === "collectDues" || kind === "blockParty") {
        const amount = kind === "collectDues" ? RULES.collectDuesAmount : RULES.blockPartyAmount;
        openPending(draft, seat, {
            cardIds: cards,
            effect: { kind: "payment", reason: kind, amount },
            targets,
        });
    } else if (kind === "quickGrab") {
        const cardId = looseCard(draft, targets[0] ?? -1, intent.targetCardId);
        openPending(draft, seat, {
            cardIds: cards,
            effect: { kind: "quickGrab", cardId },
            targets,
        });
    } else if (kind === "swapMeet") {
        const takeCardId = looseCard(draft, targets[0] ?? -1, intent.targetCardId);
        const giveCardId = looseCard(draft, seat, intent.giveCardId);
        openPending(draft, seat, {
            cardIds: cards,
            effect: { kind: "swapMeet", takeCardId, giveCardId },
            targets,
        });
    } else {
        const set = intent.setId
            ? findSet(player(draft, targets[0] ?? -1), intent.setId)
            : undefined;
        if (!set || !isComplete(set))
            fail("SET_NOT_COMPLETE", "Hostile Takeover needs a complete set");
        openPending(draft, seat, {
            cardIds: cards,
            effect: { kind: "hostileTakeover", setId: set.id },
            targets,
        });
    }
}

export function playAction(draft: Draft, seat: number, intent: ActionIntent) {
    const card = cardById(intent.cardId);
    if (card.type !== "action" || card.action === "veto" || card.action === "rentSurge") {
        fail("ILLEGAL_PLAY", "Veto answers an action and Rent Surge goes with a rent card");
    }
    const owner = player(draft, seat);
    if (!owner.hand.includes(intent.cardId))
        fail("CARD_NOT_IN_HAND", `${intent.cardId} isn't in your hand`);
    const targets = targetsFor(draft, seat, card.action, intent);
    if (card.action === "storefront" || card.action === "skyscraper") {
        upgrade(draft, seat, intent, card.action);
    } else if (card.action !== "windfall") {
        startEffect(draft, { seat, kind: card.action, intent, targets });
    }
    takeFromHand(owner, intent.cardId);
    usePlays(draft);
    if (card.action !== "storefront" && card.action !== "skyscraper")
        draft.state.discard.push(intent.cardId);
    emit(draft, {
        type: "action.played",
        seat,
        cardId: intent.cardId,
        action: card.action,
        targets,
    });
    if (card.action === "windfall") draw(draft, seat, RULES.windfallDraw);
}

type RentIntent = Extract<
    Intent,
    {
        kind: "rent";
    }
>;

function rentAmount(draft: Draft, seat: number, intent: RentIntent) {
    const card = cardById(intent.cardId);
    if (card.type !== "rent") fail("ILLEGAL_PLAY", "That isn't a rent card");
    if (card.districts !== "any" && !card.districts.includes(intent.district)) {
        fail("ILLEGAL_DISTRICT", "This rent card doesn't cover that district");
    }
    const sets = player(draft, seat).sets.filter((set) => set.district === intent.district);
    const best = Math.max(0, ...sets.map(rentFor));
    if (best === 0) fail("NO_RENT", "You need a property in that district to charge rent");
    return { amount: best, citywide: card.districts === "any" };
}

export function playRent(draft: Draft, seat: number, intent: RentIntent) {
    const surges = intent.surgeCardIds ?? [];
    const owner = player(draft, seat);
    for (const id of surges) {
        const card = cardById(id);
        if (card.type !== "action" || card.action !== "rentSurge")
            fail("ILLEGAL_PLAY", "Only Rent Surge doubles rent");
    }
    const { amount, citywide } = rentAmount(draft, seat, intent);
    const targets = citywide
        ? [requireOpponent(draft, seat, intent.targetSeat)]
        : opponents(draft.state, seat);
    for (const id of [intent.cardId, ...surges]) takeFromHand(owner, id);
    usePlays(draft, 1 + surges.length);
    const total = amount * 2 ** surges.length;
    draft.state.discard.push(intent.cardId, ...surges);
    emit(draft, {
        type: "rent.charged",
        seat,
        cardId: intent.cardId,
        district: intent.district,
        amount: total,
        targets,
    });
    openPending(draft, seat, {
        cardIds: [intent.cardId, ...surges],
        effect: { kind: "payment", reason: "rent", amount: total },
        targets,
    });
}
