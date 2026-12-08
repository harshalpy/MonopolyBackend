import type { Puzzle } from "./puzzles.types";
import { castMember } from "@/modules/players/bot-cast";
import { buildScenario, type ScenarioSeat, type MatchSettings } from "@/engine";

const SETTINGS: MatchSettings = { setsToWin: 3, cashToWin: 15, timeLimitMs: null, teams: null };

const SEATS = [{ name: "You", image: null }, castMember("Ava")];

type Lesson = Omit<Puzzle, "kind" | "seat" | "seats" | "state"> & {
    table: [you: ScenarioSeat, ava: ScenarioSeat];
};

const midnightBay = {
    district: "midnight-bay" as const,
    cards: ["prop-midnight-bay-starlight-quay", "prop-midnight-bay-sapphire-point"],
};

const harborLane = {
    district: "harbor-lane" as const,
    cards: ["prop-harbor-lane-dockside-walk", "prop-harbor-lane-lantern-pier"],
};

const LESSONS: Lesson[] = [
    {
        id: "bank",
        title: "Bank your Mynt",
        brief: "Money only counts in your bank. Banked cards pay your bills and count toward the 15M you need to win.",
        goal: { kind: "bank", amount: 8 },
        hints: [
            "Tap the 5M note and choose Bank.",
            "You get 3 plays a turn, so bank the 3M as well.",
        ],
        steps: [
            { intent: { kind: "bank", cardId: "money-5-a" }, say: "Tap the 5M note to bank it." },
            {
                intent: { kind: "bank", cardId: "money-3-a" },
                say: "Nice! You have 3 plays a turn. Bank the 3M note too.",
            },
        ],
        table: [
            {
                hand: [
                    "money-5-a",
                    "money-3-a",
                    "prop-sky-terrace-cloudview-avenue",
                    "action-windfall-a",
                ],
            },
            { hand: ["money-1-a"] },
        ],
    },
    {
        id: "build",
        title: "Build a set",
        brief: "Lay properties to build sets. A set is complete when it has every property of its district.",
        goal: { kind: "completeSets", count: 1 },
        hints: ["Harbor Lane needs 2 properties.", "Lay Lantern Pier on your Harbor Lane set."],
        steps: [
            {
                intent: {
                    kind: "lay",
                    cardId: "prop-harbor-lane-lantern-pier",
                    asDistrict: "harbor-lane",
                },
                say: "Tap Lantern Pier to add it to your Harbor Lane set.",
            },
        ],
        table: [
            {
                hand: [
                    "prop-harbor-lane-lantern-pier",
                    "money-2-a",
                    "prop-crimson-plaza-ruby-boulevard",
                ],
                sets: [{ district: "harbor-lane", cards: ["prop-harbor-lane-dockside-walk"] }],
            },
            { hand: ["money-1-a"] },
        ],
    },
    {
        id: "rent",
        title: "Charge rent",
        brief: "Rent cards charge other players for the properties you own. A full Midnight Bay set charges 8M.",
        goal: { kind: "collect", amount: 8 },
        hints: ["Play the Twin Rent card on Midnight Bay.", "Ava pays from her bank."],
        steps: [
            {
                intent: {
                    kind: "rent",
                    cardId: "rent-evergreen-heights-midnight-bay-a",
                    district: "midnight-bay",
                    surgeCardIds: [],
                },
                say: "Tap Twin Rent, then charge rent for Midnight Bay.",
            },
        ],
        table: [
            { hand: ["rent-evergreen-heights-midnight-bay-a", "money-1-a"], sets: [midnightBay] },
            { hand: ["money-1-b"], bank: ["money-5-a", "money-4-a"] },
        ],
    },
    {
        id: "upgrade",
        title: "Bank now, build later",
        brief: "A Storefront or Skyscraper you banked as cash can go onto a complete set later. Each placement uses 1 play and makes that set's rent bigger.",
        goal: { kind: "collect", amount: 10 },
        hints: [
            "Tap the Storefront in your bank and put it on Harbor Lane.",
            "Then put the Skyscraper on it too, and charge rent for Harbor Lane.",
        ],
        steps: [
            {
                intent: { kind: "place", cardId: "action-storefront-a", setId: "fixture-set-1" },
                say: "Tap the Storefront in your bank, then put it on your Harbor Lane set.",
            },
            {
                intent: { kind: "place", cardId: "action-skyscraper-a", setId: "fixture-set-1" },
                say: "A Skyscraper needs a Storefront under it. Now put the Skyscraper on Harbor Lane.",
            },
            {
                intent: {
                    kind: "rent",
                    cardId: "rent-harbor-lane-sky-terrace-a",
                    district: "harbor-lane",
                    surgeCardIds: [],
                },
                say: "Harbor Lane now charges 3M + 3M + 4M. Play Twin Rent on it.",
            },
        ],
        table: [
            {
                hand: ["rent-harbor-lane-sky-terrace-a", "money-1-a"],
                bank: ["action-storefront-a", "action-skyscraper-a", "money-2-a"],
                sets: [harborLane],
            },
            { hand: ["money-1-b"], bank: ["money-10-a"] },
        ],
    },
    {
        id: "steal",
        title: "Steal with Quick Grab",
        brief: "Quick Grab takes one property that isn't part of a complete set. It lands in your matching set.",
        goal: { kind: "completeSets", count: 1 },
        hints: [
            "Ava's Scarlet Gate would finish your Crimson Plaza.",
            "Play Quick Grab on Scarlet Gate.",
        ],
        steps: [
            {
                intent: {
                    kind: "action",
                    cardId: "action-quick-grab-a",
                    targetSeat: 1,
                    targetCardId: "prop-crimson-plaza-scarlet-gate",
                },
                say: "Tap Quick Grab, pick Ava, then take her Scarlet Gate.",
            },
        ],
        table: [
            {
                hand: ["action-quick-grab-a", "money-2-a"],
                sets: [
                    {
                        district: "crimson-plaza",
                        cards: [
                            "prop-crimson-plaza-ruby-boulevard",
                            "prop-crimson-plaza-cardinal-court",
                        ],
                    },
                ],
            },
            {
                hand: ["money-1-a"],
                sets: [
                    harborLane,
                    { district: "crimson-plaza", cards: ["prop-crimson-plaza-scarlet-gate"] },
                ],
            },
        ],
    },
    {
        id: "veto",
        title: "Beat a Veto",
        brief: "A Veto cancels an action played on you. Another Veto cancels that Veto and puts the action back on.",
        goal: { kind: "collect", amount: 5 },
        hints: [
            "Play Collect Dues on Ava to charge her 5M.",
            "If Ava answers with a Veto, play your own Veto back.",
        ],
        steps: [
            {
                intent: { kind: "action", cardId: "action-collect-dues-a", targetSeat: 1 },
                say: "Tap Collect Dues and charge Ava 5M.",
            },
            {
                intent: { kind: "respond", targetSeat: 1, vetoCardId: "action-veto-a" },
                say: "Ava played a Veto! Answer with your own Veto to put the charge back on.",
            },
        ],
        table: [
            { hand: ["action-collect-dues-a", "action-veto-a"] },
            { hand: ["action-veto-b"], bank: ["money-5-a"] },
        ],
    },
    {
        id: "win",
        title: "Win the match",
        brief: "You win with 3 complete sets in different districts and 15M in your bank, at the same time.",
        goal: { kind: "win" },
        hints: [
            "You have 2 complete sets and 12M banked.",
            "Lay Aurora Way to finish Sky Terrace, then bank the 3M.",
        ],
        steps: [
            {
                intent: {
                    kind: "lay",
                    cardId: "prop-sky-terrace-aurora-way",
                    asDistrict: "sky-terrace",
                },
                say: "Tap Aurora Way to finish your Sky Terrace set. That's 3 complete sets.",
            },
            {
                intent: { kind: "bank", cardId: "money-3-a" },
                say: "Now bank the 3M to reach 15M and win.",
            },
        ],
        table: [
            {
                hand: ["prop-sky-terrace-aurora-way", "money-3-a", "action-windfall-a"],
                bank: ["money-10-a", "money-2-a"],
                sets: [
                    midnightBay,
                    harborLane,
                    {
                        district: "sky-terrace",
                        cards: [
                            "prop-sky-terrace-cloudview-avenue",
                            "prop-sky-terrace-skylark-street",
                        ],
                    },
                ],
            },
            { hand: ["money-1-a"], bank: ["money-2-b"] },
        ],
    },
];

export const TUTORIAL: readonly Puzzle[] = LESSONS.map(({ table, ...lesson }) => ({
    ...lesson,
    kind: "tutorial",
    seat: 0,
    seats: SEATS,
    state: buildScenario(table, { settings: SETTINGS, matchId: `lesson-${lesson.id}` }),
}));
