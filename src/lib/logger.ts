import pino, { type Logger, type LoggerOptions } from "pino";

import type { Env } from "@/config/env";

const REDACTED_PATHS = [
    "req.headers.authorization",
    "req.headers.cookie",
    'req.headers["x-api-key"]',
    'res.headers["set-cookie"]',
    "headers.authorization",
    "headers.cookie",
    "*.password",
    "*.passwordHash",
    "*.token",
    "*.accessToken",
    "*.refreshToken",
    "*.secret",
    "*.apiKey",
    "*.connectionString",
    "*.databaseUrl",
    "*.DATABASE_URL",
    "*.redisUrl",
    "*.REDIS_URL",
    "password",
    "token",
    "secret",
    "connectionString",
    "databaseUrl",
    "DATABASE_URL",
    "redisUrl",
    "REDIS_URL",
];

export function createLogger(env: Pick<Env, "LOG_LEVEL" | "NODE_ENV">): Logger {
    const options: LoggerOptions = {
        level: env.LOG_LEVEL,
        base: { service: "backend", env: env.NODE_ENV },
        redact: { paths: REDACTED_PATHS, censor: "[REDACTED]" },
        timestamp: pino.stdTimeFunctions.isoTime,
        formatters: {
            level: (label) => ({ level: label }),
        },
    };
    return pino(options);
}

export type { Logger };
