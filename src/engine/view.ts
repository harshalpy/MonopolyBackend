import { RULES } from "./config";
import { rentFor } from "./sets";
import { suggestPayment } from "./rules/payment";
import type { CardId, GameState, EngineEvent, PropertySet, MatchResult } from "./types";

export interface PublicPlayer {
    seat: number;
    playerId: string;
    isBot: boolean;
    team: number | null;
    handCount: number;
    hand?: CardId[];
    bank: CardId[];
    sets: PropertySet[];
}

export type Prompt =
    | {
          kind: "respond";
          targetSeat: number;
          asSource: boolean;
          vetoCardIds: CardId[];
          payment?: {
              amountDue: number;
              suggested: CardId[];
          };
      }
    | {
          kind: "pay";
          amountDue: number;
          suggested: CardId[];
      }
    | {
          kind: "discard";
          count: number;
      };

export interface SeatView {
    matchId: string;
    seq: number;
    phase: GameState["phase"];
    you: {
        seat: number;
        hand: CardId[];
        rent: Record<string, number>;
    };
    players: PublicPlayer[];
    deckCount: number;
    discardTop: CardId | null;
    turn: GameState["turn"] & {
        playsLeft: number;
    };
    goals: {
        setsToWin: number;
        cashToWin: number;
    };
    pending: GameState["pending"];
    prompts: Prompt[];
    result: MatchResult | null;
}

function promptsFor(state: GameState, seat: number): Prompt[] {
    const me = state.players[seat];
    if (!me) return [];
    if (state.phase === "discarding" && state.turn.seat === seat) {
        return [{ kind: "discard", count: me.hand.length - RULES.handLimit }];
    }
    const pending = state.pending;
    if (state.phase !== "pending" || !pending) return [];
    const vetoCardIds = me.hand.filter((id) => id.startsWith("action-veto-"));
    return pending.targets.flatMap((target): Prompt[] => {
        if (target.status === "paying" && target.seat === seat) {
            return [
                {
                    kind: "pay",
                    amountDue: target.amountDue,
                    suggested: suggestPayment(me, target.amountDue),
                },
            ];
        }
        if (target.status !== "responding") return [];
        const asSource = target.awaiting === "source";
        const responder = asSource ? pending.sourceSeat : target.seat;
        if (responder !== seat) return [];
        const owes = !asSource && pending.effect.kind === "payment" && target.amountDue > 0;
        const payment = owes
            ? { amountDue: target.amountDue, suggested: suggestPayment(me, target.amountDue) }
            : undefined;
        return [
            {
                kind: "respond",
                targetSeat: target.seat,
                asSource,
                vetoCardIds,
                ...(payment ? { payment } : {}),
            },
        ];
    });
}

function rentQuotes(sets: readonly PropertySet[]) {
    const quotes: Record<string, number> = {};
    for (const set of sets) {
        const rent = rentFor(set);
        if (rent > (quotes[set.district] ?? 0)) quotes[set.district] = rent;
    }
    return quotes;
}

function teammatesOf(teams: readonly number[] | null, seat: number): number[] {
    if (!teams) return [];
    const team = teams[seat];
    return teams.flatMap((t, s) => (t === team && s !== seat ? [s] : []));
}

export function projectView(state: GameState, seat: number): SeatView {
    const mates = new Set(teammatesOf(state.settings.teams, seat));
    return {
        matchId: state.matchId,
        seq: state.seq,
        phase: state.phase,
        you: {
            seat,
            hand: [...(state.players[seat]?.hand ?? [])],
            rent: rentQuotes(state.players[seat]?.sets ?? []),
        },
        players: state.players.map((p) => ({
            seat: p.seat,
            playerId: p.playerId,
            isBot: p.isBot,
            team: state.settings.teams?.[p.seat] ?? null,
            handCount: p.hand.length,
            ...(mates.has(p.seat) ? { hand: [...p.hand] } : {}),
            bank: [...p.bank],
            sets: structuredClone(p.sets),
        })),
        deckCount: state.deck.length,
        discardTop: state.discard.at(-1) ?? null,
        turn: { ...state.turn, playsLeft: RULES.playsPerTurn - state.turn.playsUsed },
        goals: { setsToWin: state.settings.setsToWin, cashToWin: state.settings.cashToWin },
        pending: structuredClone(state.pending),
        prompts: promptsFor(state, seat),
        result: state.result,
    };
}

export function filterEvents(
    events: readonly EngineEvent[],
    seat: number,
    teams: readonly number[] | null = null
): EngineEvent[] {
    const sees = new Set([seat, ...teammatesOf(teams, seat)]);
    return events.map((event) =>
        event.type === "cards.drawn" && !sees.has(event.seat) ? { ...event, cardIds: [] } : event
    );
}
