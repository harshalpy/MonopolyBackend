import type { Intent } from "../types";
import type { SeatView } from "../view";
import { setSize } from "../catalogue/districts";
import { cardById, cardValue } from "../catalogue/cards";
import { rentFor, bankTotal, isComplete, completeDistricts } from "../sets";

export interface BotStyle {
    aggression: number;
    savesVeto: boolean;
}

const me = (view: SeatView) => view.players[view.you.seat];

function goalGap(view: SeatView) {
    const own = me(view);
    if (!own) return { sets: 1, cash: 1 };
    const sets = Math.max(0, view.goals.setsToWin - completeDistricts(own)) / view.goals.setsToWin;
    const cash = Math.max(0, view.goals.cashToWin - bankTotal(own)) / view.goals.cashToWin;
    return { sets, cash };
}

function layScore(
    view: SeatView,
    intent: Extract<
        Intent,
        {
            kind: "lay";
        }
    >
) {
    const sets =
        me(view)?.sets.filter((s) => s.district === intent.asDistrict && !isComplete(s)) ?? [];
    const progress = Math.max(0, ...sets.map((s) => s.cards.length));
    const completes = progress + 1 >= setSize(intent.asDistrict);
    return 40 + progress * 10 + (completes ? 40 : 0) + goalGap(view).sets * 20;
}

function bankScore(view: SeatView, cardId: string) {
    const card = cardById(cardId);
    const base = card.type === "money" ? 30 : 8;
    return base + cardValue(cardId) * 3 * (0.5 + goalGap(view).cash);
}

function actionScore(
    view: SeatView,
    intent: Extract<
        Intent,
        {
            kind: "action";
        }
    >,
    style: BotStyle
) {
    const card = cardById(intent.cardId);
    if (card.type !== "action") return 0;
    const steal = {
        hostileTakeover: 95,
        quickGrab: 55,
        swapMeet: 35,
        collectDues: 45,
        blockParty: 40,
    } as const;
    if (card.action in steal) return steal[card.action as keyof typeof steal] * style.aggression;
    if (card.action === "windfall") return 50;
    return 60;
}

function rentScore(
    view: SeatView,
    intent: Extract<
        Intent,
        {
            kind: "rent";
        }
    >,
    style: BotStyle
) {
    const sets = me(view)?.sets.filter((s) => s.district === intent.district) ?? [];
    const amount = Math.max(0, ...sets.map(rentFor)) * 2 ** (intent.surgeCardIds?.length ?? 0);
    const surgeCost = (intent.surgeCardIds?.length ?? 0) * 12;
    return amount * 9 * style.aggression - surgeCost + (amount >= 4 ? 15 : -10);
}

function respondScore(
    view: SeatView,
    intent: Extract<
        Intent,
        {
            kind: "respond";
        }
    >,
    style: BotStyle
) {
    if (!intent.vetoCardId) return 10;
    const effect = view.pending?.effect;
    const stakes =
        effect?.kind === "hostileTakeover"
            ? 100
            : effect?.kind === "payment"
              ? effect.amount * 6
              : 30;
    return style.savesVeto ? stakes - 20 : stakes;
}

function placeScore(
    view: SeatView,
    intent: Extract<
        Intent,
        {
            kind: "place";
        }
    >,
    style: BotStyle
) {
    const cashCost = cardValue(intent.cardId) * 3 * (0.5 + goalGap(view).cash);
    if (intent.asDistrict) {
        return (
            layScore(view, { kind: "lay", cardId: intent.cardId, asDistrict: intent.asDistrict }) -
            cashCost
        );
    }
    return actionScore(view, { kind: "action", cardId: intent.cardId }, style) - cashCost;
}

export function scoreIntent(view: SeatView, intent: Intent, style: BotStyle): number {
    switch (intent.kind) {
        case "lay":
            return layScore(view, intent);
        case "bank":
            return bankScore(view, intent.cardId);
        case "action":
            return actionScore(view, intent, style);
        case "rent":
            return rentScore(view, intent, style);
        case "respond":
            return respondScore(view, intent, style);
        case "endTurn":
            return 1;
        case "place":
            return placeScore(view, intent, style);
        case "pay":
        case "discard":
        case "moveWild":
        case "moveUpgrade":
            return 5;
        case "bankUpgrade":
            return bankScore(view, intent.cardId);
    }
}
