import { z } from "zod";

export const OPS_CONFIG = {
    "game.timerWorker": {
        schema: z.object({
            concurrency: z.number().int().min(1).max(64),
            leaseSeconds: z.number().int().min(5).max(600),
        }),
        default: { concurrency: 8, leaseSeconds: 30 },
        description:
            "Game timer worker: matches handled at once per instance, and seconds a claimed timer stays leased before it's retried",
    },
    "rooms.lobbyGraceSeconds": {
        schema: z.number().int().min(1).max(300),
        default: 15,
        description:
            "Seconds a lobby seat waits for its player's socket to come back before the seat is given up",
    },
    "rooms.publicListSize": {
        schema: z.number().int().min(1).max(100),
        default: 30,
        description: "Open public rooms listed by GET /rooms/public, newest first",
    },
    "coinTables.ticketTtlSeconds": {
        schema: z.number().int().min(60).max(86400),
        default: 1800,
        description:
            "Seconds a Coin table queue ticket lives; players queued longer are dropped before a table is seated",
    },
    "coinTables.pairWindowSeconds": {
        schema: z.number().int().min(60).max(86400),
        default: 3600,
        description:
            "Rolling window, in seconds, over which coinTables.pairCapPerHour counts two players seated together",
    },
    "progress.maxPins": {
        schema: z.number().int().min(0).max(10),
        default: 3,
        description: "Achievements a player can pin to their profile",
    },
} as const;
