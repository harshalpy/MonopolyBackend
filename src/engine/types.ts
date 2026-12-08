import type { RngState } from "./rng";
import type { ActionKind } from "./catalogue/cards";
import type { DistrictId } from "./catalogue/districts";

export type CardId = string;

export type Phase = "playing" | "pending" | "discarding" | "finished";

export interface MatchSettings {
    setsToWin: number;
    cashToWin: number;
    timeLimitMs: number | null;
    teams: readonly number[] | null;
}

export interface SeatInfo {
    playerId: string;
    isBot: boolean;
}

export interface PlacedCard {
    cardId: CardId;
    asDistrict: DistrictId;
}

export interface PropertySet {
    id: string;
    district: DistrictId;
    cards: PlacedCard[];
    storefront: CardId | null;
    skyscraper: CardId | null;
}

export interface PlayerState {
    seat: number;
    playerId: string;
    isBot: boolean;
    hand: CardId[];
    bank: CardId[];
    sets: PropertySet[];
}

export type TargetStatus = "responding" | "paying" | "done" | "cancelled";

export interface PendingTarget {
    seat: number;
    vetoes: number;
    awaiting: "target" | "source";
    status: TargetStatus;
    amountDue: number;
}

export type PendingEffect =
    | {
          kind: "payment";
          reason: "rent" | "collectDues" | "blockParty";
          amount: number;
      }
    | {
          kind: "quickGrab";
          cardId: CardId;
      }
    | {
          kind: "swapMeet";
          takeCardId: CardId;
          giveCardId: CardId;
      }
    | {
          kind: "hostileTakeover";
          setId: string;
      };

export interface Pending {
    id: string;
    sourceSeat: number;
    cardIds: CardId[];
    effect: PendingEffect;
    targets: PendingTarget[];
}

export interface MatchResult {
    winnerSeats: number[];
    reason: "goal" | "timeUp";
    standings: {
        seat: number;
        netWorth: number;
        completeSets: number;
        bank: number;
    }[];
}

export interface GameState {
    matchId: string;
    version: number;
    seq: number;
    rng: RngState;
    settings: MatchSettings;
    phase: Phase;
    turn: {
        seat: number;
        playsUsed: number;
        number: number;
    };
    deck: CardId[];
    discard: CardId[];
    players: PlayerState[];
    pending: Pending | null;
    result: MatchResult | null;
    nextId: number;
}

export type Intent =
    | {
          kind: "bank";
          cardId: CardId;
      }
    | {
          kind: "lay";
          cardId: CardId;
          asDistrict: DistrictId;
          setId?: string | undefined;
      }
    | {
          kind: "moveWild";
          cardId: CardId;
          asDistrict: DistrictId;
          setId?: string | undefined;
      }
    | {
          kind: "place";
          cardId: CardId;
          setId?: string | undefined;
          asDistrict?: DistrictId | undefined;
      }
    | {
          kind: "moveUpgrade";
          cardId: CardId;
          setId: string;
      }
    | {
          kind: "bankUpgrade";
          cardId: CardId;
      }
    | {
          kind: "action";
          cardId: CardId;
          targetSeat?: number | undefined;
          targetCardId?: CardId | undefined;
          giveCardId?: CardId | undefined;
          setId?: string | undefined;
      }
    | {
          kind: "rent";
          cardId: CardId;
          district: DistrictId;
          targetSeat?: number | undefined;
          surgeCardIds?: CardId[] | undefined;
      }
    | {
          kind: "respond";
          targetSeat: number;
          vetoCardId?: CardId | undefined;
      }
    | {
          kind: "pay";
          cardIds: CardId[];
      }
    | {
          kind: "discard";
          cardIds: CardId[];
      }
    | {
          kind: "endTurn";
      };

export type SystemIntent =
    | {
          kind: "timeout";
      }
    | {
          kind: "timeUp";
      };

export type EngineEvent =
    | {
          type: "turn.started";
          seat: number;
          turn: number;
      }
    | {
          type: "cards.drawn";
          seat: number;
          count: number;
          cardIds: CardId[];
      }
    | {
          type: "deck.reshuffled";
          count: number;
      }
    | {
          type: "card.banked";
          seat: number;
          cardId: CardId;
      }
    | {
          type: "property.laid";
          seat: number;
          cardId: CardId;
          setId: string;
          asDistrict: DistrictId;
      }
    | {
          type: "wild.moved";
          seat: number;
          cardId: CardId;
          setId: string;
          asDistrict: DistrictId;
      }
    | {
          type: "action.played";
          seat: number;
          cardId: CardId;
          action: ActionKind;
          targets: number[];
      }
    | {
          type: "rent.charged";
          seat: number;
          cardId: CardId;
          district: DistrictId;
          amount: number;
          targets: number[];
      }
    | {
          type: "veto.played";
          seat: number;
          cardId: CardId;
          targetSeat: number;
          sourceSeat: number;
      }
    | {
          type: "action.resolved";
          targetSeat: number;
          outcome: "applied" | "cancelled";
      }
    | {
          type: "payment.made";
          from: number;
          to: number;
          cardIds: CardId[];
          amount: number;
          due: number;
      }
    | {
          type: "cards.taken";
          from: number;
          to: number;
          cardIds: CardId[];
      }
    | {
          type: "cards.swapped";
          seatA: number;
          seatB: number;
          cardA: CardId;
          cardB: CardId;
      }
    | {
          type: "set.upgraded";
          seat: number;
          setId: string;
          cardId: CardId;
      }
    | {
          type: "upgrades.returned";
          seat: number;
          cardIds: CardId[];
      }
    | {
          type: "bank.placed";
          seat: number;
          cardId: CardId;
          setId: string;
          asDistrict: DistrictId | null;
      }
    | {
          type: "upgrade.moved";
          seat: number;
          cardId: CardId;
          fromSetId: string;
          setId: string;
      }
    | {
          type: "upgrade.banked";
          seat: number;
          cardId: CardId;
          fromSetId: string;
      }
    | {
          type: "discard.required";
          seat: number;
          count: number;
      }
    | {
          type: "cards.discarded";
          seat: number;
          cardIds: CardId[];
      }
    | {
          type: "turn.ended";
          seat: number;
      }
    | {
          type: "turn.outOfPlays";
          seat: number;
      }
    | {
          type: "match.won";
          result: MatchResult;
      };

export type EngineErrorCode =
    | "MATCH_FINISHED"
    | "NOT_YOUR_TURN"
    | "WRONG_PHASE"
    | "NO_PLAYS_LEFT"
    | "CARD_NOT_IN_HAND"
    | "CARD_NOT_ON_TABLE"
    | "CARD_NOT_IN_BANK"
    | "CANNOT_BANK_PROPERTY"
    | "ILLEGAL_DISTRICT"
    | "ILLEGAL_TARGET"
    | "ILLEGAL_PLAY"
    | "SET_NOT_COMPLETE"
    | "NO_RENT"
    | "INSUFFICIENT_PAYMENT"
    | "BANK_FIRST"
    | "WRONG_DISCARD_COUNT";

export interface EngineError {
    code: EngineErrorCode;
    message: string;
}

export type ApplyResult =
    | {
          ok: true;
          state: GameState;
          events: EngineEvent[];
      }
    | {
          ok: false;
          error: EngineError;
      };
