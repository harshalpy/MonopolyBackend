import type { DistrictId } from "./catalogue/districts";
import { bankTotal, tableValue, isComplete } from "./sets";
import type { CardId, GameState, EngineEvent } from "./types";

export type Moment =
    | {
          kind: "takeover";
          seat: number;
          targetSeat: number;
          district: DistrictId;
      }
    | {
          kind: "vetoWar";
          seat: number;
          targetSeat: number;
          vetoes: number;
      }
    | {
          kind: "bigRent";
          seat: number;
          amount: number;
          payers: number;
      }
    | {
          kind: "setComplete";
          seat: number;
          district: DistrictId;
      }
    | {
          kind: "revenge";
          seat: number;
          targetSeat: number;
      }
    | {
          kind: "powerTurn";
          seat: number;
          sets: number;
      }
    | {
          kind: "comeback";
          seat: number;
      };

export interface MomentTracker {
    turnSeat: number;
    setsAtTurnStart: number;
    everLast: number[];
    taken: {
        cardIds: CardId[];
        from: number;
        to: number;
        turn: number;
    }[];
}

const VETO_WAR = 3;

const BIG_RENT = 10;

const TAKEN_MEMORY = 20;

const REVENGE_ROUNDS = 2;

const LAST_PLACE_FROM_TURN = 3;

function completeDistricts(state: GameState, seat: number) {
    const sets = state.players[seat]?.sets ?? [];
    return new Set(sets.filter(isComplete).map((set) => set.district));
}

function loneLastSeat(state: GameState) {
    const worth = state.players.map((p) => bankTotal(p) + tableValue(p));
    const lowest = Math.min(...worth);
    const seats = worth.flatMap((w, seat) => (w === lowest ? [seat] : []));
    return seats.length === 1 ? (seats[0] ?? null) : null;
}

export function newMomentTracker(state: GameState): MomentTracker {
    return {
        turnSeat: state.turn.seat,
        setsAtTurnStart: completeDistricts(state, state.turn.seat).size,
        everLast: [],
        taken: [],
    };
}

interface Batch {
    tracker: MomentTracker;
    before: GameState;
    after: GameState;
    moments: Moment[];
}

function onTaken(
    batch: Batch,
    event: Extract<
        EngineEvent,
        {
            type: "cards.taken";
        }
    >
) {
    const { before, after, tracker, moments } = batch;
    const effect = before.pending?.effect;
    if (effect?.kind === "hostileTakeover") {
        const set = before.players[event.from]?.sets.find((s) => s.id === effect.setId);
        if (set)
            moments.push({
                kind: "takeover",
                seat: event.to,
                targetSeat: event.from,
                district: set.district,
            });
    }
    const window = REVENGE_ROUNDS * after.players.length;
    const avenged = tracker.taken.some(
        (t) =>
            t.from === event.to &&
            t.to === event.from &&
            after.turn.number - t.turn <= window &&
            t.cardIds.some((id) => event.cardIds.includes(id))
    );
    if (avenged) moments.push({ kind: "revenge", seat: event.to, targetSeat: event.from });
    tracker.taken = [
        ...tracker.taken,
        { cardIds: event.cardIds, from: event.from, to: event.to, turn: after.turn.number },
    ].slice(-TAKEN_MEMORY);
}

function onVeto(
    batch: Batch,
    event: Extract<
        EngineEvent,
        {
            type: "veto.played";
        }
    >
) {
    const target = batch.before.pending?.targets.find((t) => t.seat === event.targetSeat);
    const vetoes = (target?.vetoes ?? 0) + 1;
    if (vetoes === VETO_WAR)
        batch.moments.push({
            kind: "vetoWar",
            seat: event.sourceSeat,
            targetSeat: event.targetSeat,
            vetoes,
        });
}

function onTurnStarted(
    batch: Batch,
    event: Extract<
        EngineEvent,
        {
            type: "turn.started";
        }
    >
) {
    const { tracker, before, after, moments } = batch;
    const previous = tracker.turnSeat;
    const gained = completeDistricts(after, previous).size - tracker.setsAtTurnStart;
    if (before.turn.playsUsed >= 3 && gained > 0)
        moments.push({ kind: "powerTurn", seat: previous, sets: gained });
    tracker.turnSeat = event.seat;
    tracker.setsAtTurnStart = completeDistricts(after, event.seat).size;
    const last = event.turn >= LAST_PLACE_FROM_TURN ? loneLastSeat(after) : null;
    if (last !== null && !tracker.everLast.includes(last)) tracker.everLast.push(last);
}

function onRent(
    batch: Batch,
    event: Extract<
        EngineEvent,
        {
            type: "rent.charged";
        }
    >
) {
    const amount = event.amount * event.targets.length;
    if (amount >= BIG_RENT)
        batch.moments.push({
            kind: "bigRent",
            seat: event.seat,
            amount,
            payers: event.targets.length,
        });
}

function onWon(
    batch: Batch,
    event: Extract<
        EngineEvent,
        {
            type: "match.won";
        }
    >
) {
    for (const seat of event.result.winnerSeats) {
        if (batch.tracker.everLast.includes(seat)) batch.moments.push({ kind: "comeback", seat });
    }
}

function newSets(batch: Batch) {
    const tookOver = new Set(batch.moments.flatMap((m) => (m.kind === "takeover" ? [m.seat] : [])));
    for (const p of batch.after.players) {
        if (tookOver.has(p.seat)) continue;
        const had = completeDistricts(batch.before, p.seat);
        for (const district of completeDistricts(batch.after, p.seat)) {
            if (!had.has(district))
                batch.moments.push({ kind: "setComplete", seat: p.seat, district });
        }
    }
}

export function trackMoments(
    tracker: MomentTracker,
    before: GameState,
    events: readonly EngineEvent[],
    after: GameState
): {
    tracker: MomentTracker;
    moments: Moment[];
} {
    const batch: Batch = { tracker: structuredClone(tracker), before, after, moments: [] };
    for (const event of events) {
        if (event.type === "cards.taken") onTaken(batch, event);
        else if (event.type === "veto.played") onVeto(batch, event);
        else if (event.type === "turn.started") onTurnStarted(batch, event);
        else if (event.type === "rent.charged") onRent(batch, event);
        else if (event.type === "match.won") onWon(batch, event);
    }
    newSets(batch);
    return { tracker: batch.tracker, moments: batch.moments };
}
