import { seedRng } from "./rng";
import { CARDS } from "./catalogue/cards";
import type { DistrictId } from "./catalogue/districts";
import type { CardId, GameState, PropertySet, MatchSettings } from "./types";

export interface ScenarioSeat {
    playerId?: string;
    isBot?: boolean;
    hand?: CardId[];
    bank?: CardId[];
    sets?: {
        district: DistrictId;
        cards: CardId[];
        storefront?: CardId;
        skyscraper?: CardId;
    }[];
}

export interface ScenarioOptions {
    settings: MatchSettings;
    matchId?: string;
    turnSeat?: number;
    deck?: CardId[];
}

export function buildScenario(seats: readonly ScenarioSeat[], options: ScenarioOptions) {
    const used = new Set<CardId>();
    const claim = (ids: CardId[]) => {
        for (const id of ids) {
            if (used.has(id)) throw new Error(`${id} placed twice`);
            if (!CARDS.some((c) => c.id === id)) throw new Error(`Unknown card ${id}`);
            used.add(id);
        }
        return ids;
    };
    let setNumber = 0;
    const players = seats.map((seat, index) => ({
        seat: index,
        playerId: seat.playerId ?? `p${index}`,
        isBot: seat.isBot ?? false,
        hand: claim(seat.hand ?? []),
        bank: claim(seat.bank ?? []),
        sets: (seat.sets ?? []).map((set): PropertySet => {
            setNumber += 1;
            claim([
                ...set.cards,
                ...(set.storefront ? [set.storefront] : []),
                ...(set.skyscraper ? [set.skyscraper] : []),
            ]);
            return {
                id: `fixture-set-${setNumber}`,
                district: set.district,
                cards: set.cards.map((cardId) => ({ cardId, asDistrict: set.district })),
                storefront: set.storefront ?? null,
                skyscraper: set.skyscraper ?? null,
            };
        }),
    }));
    const front = claim(options.deck ?? []);
    const rest = CARDS.map((c) => c.id).filter((id) => !used.has(id));
    const matchId = options.matchId ?? "fixture";
    const state: GameState = {
        matchId,
        version: 0,
        seq: 0,
        rng: seedRng(matchId),
        settings: options.settings,
        phase: "playing",
        turn: { seat: options.turnSeat ?? 0, playsUsed: 0, number: 1 },
        deck: [...front, ...rest],
        discard: [],
        players,
        pending: null,
        result: null,
        nextId: 100,
    };
    return state;
}
