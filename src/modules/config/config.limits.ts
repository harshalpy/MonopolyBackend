import { z } from "zod";

const authRateRule = z.object({
    window: z.number().int().min(1).max(3600),
    max: z.number().int().min(1).max(100000),
});

const authRateLimits = z.object({
    default: authRateRule,
    signIn: authRateRule,
    signUp: authRateRule,
    passwordReset: authRateRule,
});

const DEFAULT_AUTH_RATE_LIMITS = {
    default: { window: 10, max: 100 },
    signIn: { window: 10, max: 3 },
    signUp: { window: 10, max: 3 },
    passwordReset: { window: 60, max: 3 },
};

export const pageSize = z
    .object({ default: z.number().int().min(1).max(100), max: z.number().int().max(100) })
    .refine((v) => v.max >= v.default, { message: "max must be >= default" });

const perMinute = z.number().int().min(1).max(100000);

const routeLimits = z.object({
    default: perMinute,
    routes: z.record(z.string().regex(/^[A-Z]+ \/\S*$/), perMinute),
});

export const RATE_LIMIT_CONFIG = {
    "rateLimit.ipPerMinute": {
        schema: perMinute,
        default: 300,
        description: "HTTP requests a signed-out client IP can make per minute before 429",
    },
    "rateLimit.playerPerMinute": {
        schema: perMinute,
        default: 600,
        description: "HTTP requests a signed-in player can make per minute before 429",
    },
    "rateLimit.routePerMinute": {
        schema: routeLimits,
        default: {
            default: 120,
            routes: {
                "POST /api/v1/puzzles/:id/intent": 240,
                "GET /api/v1/avatars/:id": 600,
                "POST /api/v1/me/avatar": 10,
                "POST /api/v1/realtime/ticket": 30,
            },
        },
        description:
            "Requests per minute for one API route from one IP and user agent; `routes` overrides the default per `METHOD /path` (ids as `:id`)",
    },
    "auth.rateLimit": {
        schema: authRateLimits,
        default: DEFAULT_AUTH_RATE_LIMITS,
        description:
            "Auth requests per IP and path: max per window (seconds); signIn also covers password and email changes",
    },
    "auth.resetsPerEmailPerHour": {
        schema: z.number().int().min(1).max(100),
        default: 3,
        description:
            "Password reset emails one address can be sent per rolling hour; later requests still answer 200 but send nothing",
    },
    "realtime.messagesPerSecond": {
        schema: z.object({
            rate: z.number().min(0.1).max(1000),
            burst: z.number().int().min(1).max(1000),
        }),
        default: { rate: 5, burst: 20 },
        description:
            "WebSocket messages one connection may send: a token bucket refilling `rate` per second up to `burst`; going over closes it with 1008",
    },
    "realtime.maxQueuedMessages": {
        schema: z.number().int().min(1).max(1000),
        default: 20,
        description:
            "WebSocket messages one connection may have waiting to be handled; more closes it with 1008",
    },
    "realtime.failedJoinsPerMinute": {
        schema: z.number().int().min(1).max(1000),
        default: 10,
        description:
            "Failed room.join attempts (missing, full, started, or kicked) a player may make per minute before joins are refused",
    },
} as const;
