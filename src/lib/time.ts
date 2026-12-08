export const DAY_MS = 86400000;

export const dayOf = (at: number | Date) => new Date(at).toISOString().slice(0, 10);

export const startOfUtcDay = (at: number) => Math.floor(at / DAY_MS) * DAY_MS;

export const nextUtcMidnight = (at: number) => new Date(startOfUtcDay(at) + DAY_MS).toISOString();
