import { checkGoal } from "./win";
import { cardById } from "../catalogue/cards";
import { findSet, findPlaced } from "../sets";
import type { CardId, Pending, PendingEffect, PendingTarget } from "../types";
import { fail, emit, newId, player, takeFromHand, type Draft } from "../draft";
import {
    payableCards,
    makePayment,
    transferCards,
    suggestPayment,
    validatePayment,
} from "./payment";

export interface PendingStart {
    cardIds: CardId[];
    effect: PendingEffect;
    targets: number[];
}

function hasVeto(payer: ReturnType<typeof player>) {
    return payer.hand.some((id) => id.startsWith("action-veto-"));
}

export function openPending(
    draft: Draft,
    seat: number,
    { cardIds, effect, targets }: PendingStart
) {
    if (targets.length === 0) return;
    const pending: Pending = {
        id: newId(draft, "prompt"),
        sourceSeat: seat,
        cardIds,
        effect,
        targets: targets.map((target) => ({
            seat: target,
            vetoes: 0,
            awaiting: "target",
            status: "responding",
            amountDue: effect.kind === "payment" ? effect.amount : 0,
        })),
    };
    draft.state.pending = pending;
    draft.state.phase = "pending";
    if (effect.kind === "payment") {
        for (const target of pending.targets) settleEmptyPayer(draft, pending, target);
        settlePending(draft);
    }
}

function currentPending(draft: Draft) {
    const { pending } = draft.state;
    if (!pending || draft.state.phase !== "pending")
        fail("WRONG_PHASE", "Nothing is waiting for a response");
    return pending;
}

function settleEmptyPayer(draft: Draft, pending: Pending, target: PendingTarget) {
    if (target.status !== "responding" || pending.effect.kind !== "payment") return;
    const payer = player(draft, target.seat);
    if (payableCards(payer).length > 0 || hasVeto(payer)) return;
    emit(draft, {
        type: "action.resolved",
        targetSeat: target.seat,
        outcome: "applied",
    });
    makePayment(draft, {
        fromSeat: target.seat,
        toSeat: pending.sourceSeat,
        cardIds: [],
        due: target.amountDue,
    });
    target.status = "done";
}

function payNow(draft: Draft, pending: Pending, target: PendingTarget) {
    const payer = player(draft, target.seat);
    if (payableCards(payer).length === 0) {
        makePayment(draft, {
            fromSeat: target.seat,
            toSeat: pending.sourceSeat,
            cardIds: [],
            due: target.amountDue,
        });
        target.status = "done";
        return;
    }
    target.status = "paying";
}

function steal(draft: Draft, pending: Pending, target: PendingTarget) {
    const { effect, sourceSeat } = pending;
    const victim = player(draft, target.seat);
    if (effect.kind === "quickGrab" && findPlaced(victim, effect.cardId)) {
        transferCards(draft, target.seat, sourceSeat, [effect.cardId]);
        emit(draft, {
            type: "cards.taken",
            from: target.seat,
            to: sourceSeat,
            cardIds: [effect.cardId],
        });
    }
    if (effect.kind === "swapMeet" && findPlaced(victim, effect.takeCardId)) {
        transferCards(draft, target.seat, sourceSeat, [effect.takeCardId]);
        transferCards(draft, sourceSeat, target.seat, [effect.giveCardId]);
        emit(draft, {
            type: "cards.swapped",
            seatA: sourceSeat,
            seatB: target.seat,
            cardA: effect.giveCardId,
            cardB: effect.takeCardId,
        });
    }
    if (effect.kind === "hostileTakeover") takeSet(draft, pending, target.seat, effect.setId);
    target.status = "done";
}

function takeSet(draft: Draft, pending: Pending, fromSeat: number, setId: string) {
    const from = player(draft, fromSeat);
    const set = findSet(from, setId);
    if (!set) return;
    from.sets = from.sets.filter((s) => s.id !== setId);
    player(draft, pending.sourceSeat).sets.push(set);
    const upgrades = [set.storefront, set.skyscraper].filter((id): id is CardId => id !== null);
    const cardIds = [...set.cards.map((c) => c.cardId), ...upgrades];
    emit(draft, { type: "cards.taken", from: fromSeat, to: pending.sourceSeat, cardIds });
}

function resolveTarget(draft: Draft, pending: Pending, target: PendingTarget) {
    const cancelled = target.vetoes % 2 === 1;
    emit(draft, {
        type: "action.resolved",
        targetSeat: target.seat,
        outcome: cancelled ? "cancelled" : "applied",
    });
    if (cancelled) {
        target.status = "cancelled";
        return;
    }
    if (pending.effect.kind === "payment") payNow(draft, pending, target);
    else steal(draft, pending, target);
}

function settlePending(draft: Draft) {
    const { state } = draft;
    const pending = state.pending;
    if (
        !pending ||
        pending.targets.some((t) => t.status === "responding" || t.status === "paying")
    ) {
        return;
    }
    state.pending = null;
    state.phase = "playing";
    checkGoal(draft, pending.sourceSeat);
}

export function respond(draft: Draft, seat: number, targetSeat: number, vetoCardId?: CardId) {
    const pending = currentPending(draft);
    const target = pending.targets.find((t) => t.seat === targetSeat && t.status === "responding");
    if (!target) fail("ILLEGAL_TARGET", "That player isn't responding to anything");
    const expected = target.awaiting === "target" ? target.seat : pending.sourceSeat;
    if (seat !== expected) fail("NOT_YOUR_TURN", "It isn't your response");
    if (vetoCardId !== undefined) {
        const card = cardById(vetoCardId);
        if (card.type !== "action" || card.action !== "veto")
            fail("ILLEGAL_PLAY", "Only a Veto can respond");
        takeFromHand(player(draft, seat), vetoCardId);
        draft.state.discard.push(vetoCardId);
        target.vetoes += 1;
        target.awaiting = target.awaiting === "target" ? "source" : "target";
        emit(draft, {
            type: "veto.played",
            seat,
            cardId: vetoCardId,
            targetSeat,
            sourceSeat: pending.sourceSeat,
        });
        return;
    }
    resolveTarget(draft, pending, target);
    settlePending(draft);
}

export function pay(draft: Draft, seat: number, cardIds: CardId[]) {
    const pending = currentPending(draft);
    const target = pending.targets.find((t) => t.seat === seat && t.status === "paying");
    if (!target) fail("WRONG_PHASE", "You don't owe anything right now");
    validatePayment(player(draft, seat), cardIds, target.amountDue);
    makePayment(draft, {
        fromSeat: seat,
        toSeat: pending.sourceSeat,
        cardIds,
        due: target.amountDue,
    });
    target.status = "done";
    settlePending(draft);
}

export function timeoutPending(draft: Draft) {
    const pending = currentPending(draft);
    for (const target of pending.targets) {
        if (target.status === "responding") resolveTarget(draft, pending, target);
    }
    for (const target of pending.targets) {
        if (target.status !== "paying") continue;
        const owner = player(draft, target.seat);
        makePayment(draft, {
            fromSeat: target.seat,
            toSeat: pending.sourceSeat,
            cardIds: suggestPayment(owner, target.amountDue),
            due: target.amountDue,
        });
        target.status = "done";
    }
    settlePending(draft);
}
