import { createLogger } from "@/lib/logger";
import { createDatabase } from "@/db/client";
import { loadEnv, type Env } from "@/config/env";
import type { V1Dependencies } from "@/routes/v1";
import { assertLocalServices } from "./local-only";
import { createApp, type AppDependencies } from "@/app";

assertLocalServices();

export const TEST_ORIGIN = "http://localhost:8000";

export const baseEnvVars = {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://database_backend:not_a_real_password@127.0.0.1:5432/app_db",
    AUTH_DATABASE_URL:
        "postgresql://database_authentication:not_a_real_password@127.0.0.1:5432/app_db",
    REDIS_URL: "redis://:not_a_real_password@127.0.0.1:6379",
    CORS_ORIGINS: TEST_ORIGIN,
    LOG_LEVEL: "silent",
    BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-real-000",
    RESEND_API_KEY: "re_test_only_not_a_real_key",
    MAIL_FROM: "Deal Empire <no-reply@example.test>",
    AWS_ACCESS_KEY_ID: "test-access-key",
    AWS_SECRET_ACCESS_KEY: "test-secret-key",
    AWS_ENDPOINT_URL_S3: "https://s3.test.example",
    AWS_REGION: "us-east-1",
} as const;

const healthy = () => Promise.resolve();

export const failing = (message: string) => () => Promise.reject(new Error(message));

export const noAuth: V1Dependencies = {
    handleAuthRequest: () => Promise.resolve(new Response(null, { status: 404 })),
    socialProviders: [],
};

export function buildTestApp(overrides: Partial<AppDependencies> = {}) {
    const env = loadEnv({ ...baseEnvVars });
    return createApp({
        env,
        logger: createLogger(env),
        checkDatabase: healthy,
        checkRedis: healthy,
        checkGateway: healthy,
        ...noAuth,
        ...overrides,
    });
}

function ownerUrl(): string {
    const url = process.env.DATABASE_URL_UNPOOLED;
    if (!url) throw new Error("Set DATABASE_URL_UNPOOLED (database_owner) for integration tests");
    return url;
}

export function testDatabases(env: Env) {
    const logger = createLogger(env);
    const open = (url: string, name: string) =>
        createDatabase({ url, poolMax: 4, ssl: env.DATABASE_SSL, name }, logger);
    const app = open(env.DATABASE_URL, "test-backend");
    const auth = open(env.AUTH_DATABASE_URL, "test-auth");
    const owner = open(ownerUrl(), "test-owner");
    return {
        app,
        auth,
        owner,
        async close() {
            await Promise.all([app.close(), auth.close(), owner.close()]);
        },
    };
}
