export const DISTRICT_IDS = [
    "harbor-lane",
    "sky-terrace",
    "blossom-row",
    "ember-quarter",
    "crimson-plaza",
    "sunbeam-court",
    "evergreen-heights",
    "midnight-bay",
    "transit-lines",
    "power-water",
] as const;

export type DistrictId = (typeof DISTRICT_IDS)[number];

export interface District {
    id: DistrictId;
    name: string;
    rent: readonly number[];
    value: number;
    properties: readonly string[];
    upgradable: boolean;
    color: string;
    group: string;
}

export const DISTRICTS: Readonly<Record<DistrictId, District>> = {
    "harbor-lane": {
        id: "harbor-lane",
        name: "Harbor Lane",
        rent: [1, 3],
        value: 1,
        properties: ["Dockside Walk", "Lantern Pier"],
        upgradable: true,
        color: "#b07a52",
        group: "Brown",
    },
    "sky-terrace": {
        id: "sky-terrace",
        name: "Sky Terrace",
        rent: [1, 2, 4],
        value: 1,
        properties: ["Cloudview Avenue", "Skylark Street", "Aurora Way"],
        upgradable: true,
        color: "#7cc7f2",
        group: "Light Blue",
    },
    "blossom-row": {
        id: "blossom-row",
        name: "Blossom Row",
        rent: [1, 3, 4],
        value: 2,
        properties: ["Petal Lane", "Orchid Mews", "Sakura Close"],
        upgradable: true,
        color: "#c07ce0",
        group: "Purple",
    },
    "ember-quarter": {
        id: "ember-quarter",
        name: "Ember Quarter",
        rent: [2, 3, 5],
        value: 2,
        properties: ["Copper Street", "Forge Alley", "Saffron Square"],
        upgradable: true,
        color: "#f39a3c",
        group: "Orange",
    },
    "crimson-plaza": {
        id: "crimson-plaza",
        name: "Crimson Plaza",
        rent: [2, 4, 6],
        value: 3,
        properties: ["Ruby Boulevard", "Cardinal Court", "Scarlet Gate"],
        upgradable: true,
        color: "#ef5350",
        group: "Red",
    },
    "sunbeam-court": {
        id: "sunbeam-court",
        name: "Sunbeam Court",
        rent: [2, 4, 7],
        value: 3,
        properties: ["Marigold Drive", "Honeycomb Road", "Goldleaf Row"],
        upgradable: true,
        color: "#f6cf4a",
        group: "Yellow",
    },
    "evergreen-heights": {
        id: "evergreen-heights",
        name: "Evergreen Heights",
        rent: [3, 5, 7],
        value: 4,
        properties: ["Fern Hill", "Cedar Rise", "Juniper Park"],
        upgradable: true,
        color: "#3fbf7a",
        group: "Green",
    },
    "midnight-bay": {
        id: "midnight-bay",
        name: "Midnight Bay",
        rent: [4, 8],
        value: 4,
        properties: ["Starlight Quay", "Sapphire Point"],
        upgradable: true,
        color: "#6b8cff",
        group: "Dark Blue",
    },
    "transit-lines": {
        id: "transit-lines",
        name: "Transit Lines",
        rent: [1, 2, 3, 5],
        value: 2,
        properties: ["Metro Line", "Harbor Ferry", "Skyrail", "Freight Yard"],
        upgradable: false,
        color: "#a3a9b3",
        group: "Railroad",
    },
    "power-water": {
        id: "power-water",
        name: "Power & Water",
        rent: [1, 3],
        value: 2,
        properties: ["Solar Works", "Reservoir"],
        upgradable: false,
        color: "#a6e27a",
        group: "Utility",
    },
};

export const setSize = (district: DistrictId) => DISTRICTS[district].rent.length;
