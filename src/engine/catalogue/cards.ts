import { DISTRICTS, DISTRICT_IDS, type DistrictId } from "./districts";

export type ActionKind =
    | "hostileTakeover"
    | "veto"
    | "quickGrab"
    | "swapMeet"
    | "collectDues"
    | "blockParty"
    | "windfall"
    | "storefront"
    | "skyscraper"
    | "rentSurge";

export type CardDef =
    | {
          id: string;
          type: "money";
          name: string;
          value: number;
      }
    | {
          id: string;
          type: "property";
          name: string;
          value: number;
          district: DistrictId;
      }
    | {
          id: string;
          type: "wild";
          name: string;
          value: number;
          districts: readonly DistrictId[];
      }
    | {
          id: string;
          type: "action";
          name: string;
          value: number;
          action: ActionKind;
      }
    | {
          id: string;
          type: "rent";
          name: string;
          value: number;
          districts: readonly DistrictId[] | "any";
      };

const suffix = (index: number) => String.fromCharCode(97 + index);

const slug = (text: string) =>
    text
        .toLowerCase()
        .replace(/&/g, "")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");

function copies<T extends CardDef>(count: number, make: (index: number) => T): T[] {
    return Array.from({ length: count }, (_, index) => make(index));
}

const MONEY: [value: number, count: number][] = [
    [1, 6],
    [2, 5],
    [3, 3],
    [4, 3],
    [5, 2],
    [10, 1],
];

const ACTIONS: [kind: ActionKind, name: string, value: number, count: number][] = [
    ["hostileTakeover", "Hostile Takeover", 5, 2],
    ["veto", "Veto", 4, 3],
    ["quickGrab", "Quick Grab", 3, 3],
    ["swapMeet", "Swap Meet", 3, 3],
    ["collectDues", "Collect Dues", 3, 3],
    ["blockParty", "Block Party", 2, 3],
    ["windfall", "Windfall", 1, 10],
    ["storefront", "Storefront", 3, 3],
    ["skyscraper", "Skyscraper", 4, 2],
    ["rentSurge", "Rent Surge", 1, 2],
];

const TWIN_WILDS: [districts: [DistrictId, DistrictId], value: number, count: number][] = [
    [["blossom-row", "ember-quarter"], 2, 2],
    [["sky-terrace", "harbor-lane"], 1, 1],
    [["transit-lines", "sky-terrace"], 4, 1],
    [["midnight-bay", "evergreen-heights"], 4, 1],
    [["transit-lines", "evergreen-heights"], 4, 1],
    [["sunbeam-court", "crimson-plaza"], 3, 2],
    [["power-water", "transit-lines"], 2, 1],
];

const TWIN_RENTS: [DistrictId, DistrictId][] = [
    ["blossom-row", "ember-quarter"],
    ["transit-lines", "power-water"],
    ["evergreen-heights", "midnight-bay"],
    ["harbor-lane", "sky-terrace"],
    ["crimson-plaza", "sunbeam-court"],
];

function buildDeck(): CardDef[] {
    const money = MONEY.flatMap(([value, count]) =>
        copies(count, (i) => ({
            id: `money-${value}-${suffix(i)}`,
            type: "money" as const,
            name: value === 10 ? "Mynt vault" : "Mynt note",
            value,
        }))
    );
    const properties = DISTRICT_IDS.flatMap((district) =>
        DISTRICTS[district].properties.map((name) => ({
            id: `prop-${district}-${slug(name)}`,
            type: "property" as const,
            name,
            value: DISTRICTS[district].value,
            district,
        }))
    );
    const twinWilds = TWIN_WILDS.flatMap(([districts, value, count]) =>
        copies(count, (i) => ({
            id: `wild-${districts.join("-")}-${suffix(i)}`,
            type: "wild" as const,
            name: "Twin Wild",
            value,
            districts,
        }))
    );
    const spectrum = copies(2, (i) => ({
        id: `wild-spectrum-${suffix(i)}`,
        type: "wild" as const,
        name: "Spectrum Wild",
        value: 0,
        districts: DISTRICT_IDS,
    }));
    const actions = ACTIONS.flatMap(([action, name, value, count]) =>
        copies(count, (i) => ({
            id: `action-${slug(name)}-${suffix(i)}`,
            type: "action" as const,
            name,
            value,
            action,
        }))
    );
    const twinRents = TWIN_RENTS.flatMap((districts) =>
        copies(2, (i) => ({
            id: `rent-${districts.join("-")}-${suffix(i)}`,
            type: "rent" as const,
            name: "Twin Rent",
            value: 1,
            districts,
        }))
    );
    const citywide = copies(3, (i) => ({
        id: `rent-citywide-${suffix(i)}`,
        type: "rent" as const,
        name: "Citywide Rent",
        value: 3,
        districts: "any" as const,
    }));
    return [
        ...money,
        ...properties,
        ...twinWilds,
        ...spectrum,
        ...actions,
        ...twinRents,
        ...citywide,
    ];
}

export const CARDS: readonly CardDef[] = buildDeck();

const BY_ID = new Map(CARDS.map((card) => [card.id, card]));

export function cardById(id: string): CardDef {
    const card = BY_ID.get(id);
    if (!card) throw new Error(`Unknown card ${id}`);
    return card;
}

export const artKeyOf = (card: CardDef) =>
    card.type === "property" ? card.id : card.id.replace(/-[a-z]$/, "");

export const isSpectrum = (card: CardDef) => card.type === "wild" && card.value === 0;

export const cardValue = (id: string) => cardById(id).value;
