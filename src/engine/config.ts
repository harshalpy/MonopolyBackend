export const RULES = {
    startingHand: 5,
    drawPerTurn: 2,
    drawWhenEmpty: 5,
    playsPerTurn: 3,
    handLimit: 7,
    windfallDraw: 2,
    collectDuesAmount: 5,
    blockPartyAmount: 2,
    storefrontRent: 3,
    skyscraperRent: 4,
    minPlayers: 2,
    maxPlayers: 6,
} as const;

export const DEFAULT_GOALS = { setsToWin: 3, cashToWin: 15 } as const;
