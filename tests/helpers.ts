import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { createApp, type AppDependencies } from "@/app";

export const TEST_ORIGIN = "http://localhost:8000";

export const baseEnvVars = {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://app_user:not_a_real_password@127.0.0.1:5432/app_db",
    REDIS_URL: "redis://:not_a_real_password@127.0.0.1:6379",
    CORS_ORIGINS: TEST_ORIGIN,
    LOG_LEVEL: "silent",
} as const;

const healthy = () => Promise.resolve();
export const failing = (message: string) => () => Promise.reject(new Error(message));

export function buildTestApp(overrides: Partial<AppDependencies> = {}) {
    const env = loadEnv({ ...baseEnvVars });
    return createApp({
        env,
        logger: createLogger(env),
        checkDatabase: healthy,
        checkRedis: healthy,
        ...overrides,
    });
}
