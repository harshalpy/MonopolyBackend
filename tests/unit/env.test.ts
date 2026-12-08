import { baseEnvVars } from "../helpers";
import { describe, expect, test } from "bun:test";
import { EnvValidationError, loadEnv } from "@/config/env";

function issuesFor(source: Record<string, string>): readonly string[] {
    try {
        loadEnv(source);
    } catch (error: unknown) {
        if (error instanceof EnvValidationError) return error.issues;
    }
    throw new Error("expected loadEnv to throw EnvValidationError");
}

describe("loadEnv", () => {
    test("applies defaults and parses the origin allowlist", () => {
        const env = loadEnv({
            ...baseEnvVars,
            CORS_ORIGINS: "http://localhost:8000, https://app.example.com",
        });
        expect(env.PORT).toBe(6060);
        expect(env.HOST).toBe("127.0.0.1");
        expect(env.DATABASE_SSL).toBe(false);
        expect(env.CORS_ORIGINS).toEqual(["http://localhost:8000", "https://app.example.com"]);
    });
    test("reports missing variables by name", () => {
        expect(issuesFor({ NODE_ENV: "test" })).toEqual(
            expect.arrayContaining([
                "DATABASE_URL is required",
                "AUTH_DATABASE_URL is required",
                "REDIS_URL is required",
                "CORS_ORIGINS is required",
            ])
        );
    });
    test("never echoes secret values in validation errors", () => {
        const issues = issuesFor({
            ...baseEnvVars,
            DATABASE_URL: "mysql://root:super-secret-db@db.internal/app",
            REDIS_URL: "http://:super-secret-redis@cache.internal",
        });
        expect(issues.join(" ")).toContain("DATABASE_URL");
        expect(issues.join(" ")).toContain("REDIS_URL");
        expect(issues.join(" ")).not.toContain("super-secret");
    });
    test("rejects origins with paths or wildcards", () => {
        expect(issuesFor({ ...baseEnvVars, CORS_ORIGINS: "http://localhost:8000/" })).not.toEqual(
            []
        );
        expect(issuesFor({ ...baseEnvVars, CORS_ORIGINS: "*" })).not.toEqual([]);
    });
    test("needs a long auth secret and a Resend API key", () => {
        const issues = issuesFor({
            ...baseEnvVars,
            BETTER_AUTH_SECRET: "short",
            RESEND_API_KEY: "not-a-resend-key",
        });
        expect(issues).toContain("BETTER_AUTH_SECRET must be at least 32 characters");
        expect(issues).toContain("RESEND_API_KEY must be a Resend API key starting with re_");
        expect(issues.join(" ")).not.toContain("short");
    });
    test("treats empty provider variables as unset", () => {
        const env = loadEnv({ ...baseEnvVars, GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" });
        expect(env.GOOGLE_CLIENT_ID).toBeUndefined();
    });
    test("names the missing half of a sign-in provider's credentials", () => {
        expect(issuesFor({ ...baseEnvVars, GOOGLE_CLIENT_ID: "client-id" })).toEqual([
            "GOOGLE_CLIENT_SECRET is required when other Google sign-in variables are set",
        ]);
    });
    test("needs object storage credentials when AVATAR_STORAGE=s3", () => {
        const { AWS_ACCESS_KEY_ID: _, ...withoutAws } = baseEnvVars;
        expect(issuesFor(withoutAws)).toEqual(
            expect.arrayContaining(["AWS_ACCESS_KEY_ID is required when AVATAR_STORAGE=s3"])
        );
    });

    test("allows local avatar storage without AWS credentials", () => {
        const {
            AWS_ACCESS_KEY_ID: _a,
            AWS_SECRET_ACCESS_KEY: _b,
            AWS_ENDPOINT_URL_S3: _c,
            ...rest
        } = baseEnvVars;
        const env = loadEnv({ ...rest, AVATAR_STORAGE: "local" });
        expect(env.AVATAR_STORAGE).toBe("local");
        expect(env.AWS_ACCESS_KEY_ID).toBeUndefined();
    });

    test("production allows local avatars and skips SSL for Docker Postgres", () => {
        const env = loadEnv({
            ...baseEnvVars,
            NODE_ENV: "production",
            AVATAR_STORAGE: "local",
            TURNSTILE_SECRET_KEY: "turnstile",
            DATABASE_SSL: "false",
            DATABASE_URL: "postgresql://database_backend:x@postgres:5432/app_db",
            AUTH_DATABASE_URL: "postgresql://database_authentication:x@postgres:5432/app_db",
            CORS_ORIGINS: "https://playempiredeal.com",
            PUBLIC_URL: "https://api.playempiredeal.com",
            MAIL_FROM: "Deal Empire <hello@playempiredeal.com>",
        });
        expect(env.AVATAR_STORAGE).toBe("local");
        expect(env.DATABASE_SSL).toBe(false);
    });
    test("production needs a Turnstile secret so sign-up and log-in are bot-protected", () => {
        expect(issuesFor({ ...baseEnvVars, NODE_ENV: "production" })).toContain(
            "TURNSTILE_SECRET_KEY is required in production so sign-up and log-in are bot-protected"
        );
        expect(
            loadEnv({ ...baseEnvVars, TURNSTILE_SECRET_KEY: "" }).TURNSTILE_SECRET_KEY
        ).toBeUndefined();
    });
    test("TRUST_PROXY_HOPS defaults to 0", () => {
        expect(loadEnv({ ...baseEnvVars }).TRUST_PROXY_HOPS).toBe(0);
    });
    test("parses the client IP header and trusted proxy ranges", () => {
        const env = loadEnv({
            ...baseEnvVars,
            AUTH_IP_HEADER: "CF-Connecting-IP",
            TRUST_PROXY_HOPS: "1",
            TRUSTED_PROXY_CIDRS: "10.0.0.0/8, 2001:db8::/32 ,127.0.0.1",
        });
        expect(env.AUTH_IP_HEADER).toBe("cf-connecting-ip");
        expect(env.TRUSTED_PROXY_CIDRS).toEqual(["10.0.0.0/8", "2001:db8::/32", "127.0.0.1"]);
        expect(loadEnv({ ...baseEnvVars }).TRUSTED_PROXY_CIDRS).toEqual([]);
        expect(
            issuesFor({ ...baseEnvVars, TRUST_PROXY_HOPS: "1", TRUSTED_PROXY_CIDRS: "10.0.0.0/33" })
        ).toEqual(["TRUSTED_PROXY_CIDRS.0 each entry must be an IP address or CIDR range"]);
        expect(issuesFor({ ...baseEnvVars, TRUSTED_PROXY_CIDRS: "10.0.0.0/8" })).toEqual([
            "TRUSTED_PROXY_CIDRS needs TRUST_PROXY_HOPS above 0 (forwarded IPs are ignored otherwise)",
        ]);
        expect(issuesFor({ ...baseEnvVars, AUTH_IP_HEADER: "x real ip" })).toHaveLength(1);
    });
    test("production refuses plain-text transports and placeholder values", () => {
        const issues = issuesFor({
            ...baseEnvVars,
            NODE_ENV: "production",
            TURNSTILE_SECRET_KEY: "turnstile-secret",
            BETTER_AUTH_SECRET: "replace_me_with_at_least_32_random_characters",
            MAIL_FROM: "Deal Empire <no-reply@example.com>",
            DATABASE_URL: "postgresql://database_backend:x@db.example.com/app_db",
            AUTH_DATABASE_URL: "postgresql://database_authentication:x@db.example.com/app_db",
        });
        expect(issues).toEqual([
            "CORS_ORIGINS must list only https:// origins in production",
            "PUBLIC_URL must be https:// in production (PUBLIC_WS_URL is derived as wss://)",
            "DATABASE_SSL must be true for remote databases in production",
            "BETTER_AUTH_SECRET must be a real random secret in production, not the placeholder",
            "MAIL_FROM must be a verified sender on your domain in production",
        ]);
    });
    test("derives PUBLIC_WS_URL from PUBLIC_URL", () => {
        expect(loadEnv({ ...baseEnvVars }).PUBLIC_WS_URL).toBe("ws://127.0.0.1:6061/ws");
        expect(
            loadEnv({ ...baseEnvVars, PUBLIC_URL: "https://empiredeal.com/" }).PUBLIC_WS_URL
        ).toBe("wss://empiredeal.com/ws");
        expect(issuesFor({ ...baseEnvVars, PUBLIC_URL: "https://empiredeal.com/api" })).not.toEqual(
            []
        );
    });
    test("two database pools: game 8 and auth 4 connections by default", () => {
        const env = loadEnv({ ...baseEnvVars });
        expect(env.DATABASE_POOL_MAX).toBe(8);
        expect(env.AUTH_DATABASE_POOL_MAX).toBe(4);
        expect(env.ADMIN_DATABASE_URL).toBeUndefined();
        expect(issuesFor({ ...baseEnvVars, AUTH_DATABASE_URL: "mysql://x" })).toEqual([
            "AUTH_DATABASE_URL must be a postgres:// or postgresql:// connection string",
        ]);
    });
    test("production keeps admin credentials off the API host and the pools apart", () => {
        const issues = issuesFor({
            ...baseEnvVars,
            NODE_ENV: "production",
            TURNSTILE_SECRET_KEY: "turnstile-secret",
            CORS_ORIGINS: "https://dealempire.app",
            PUBLIC_URL: "https://empiredeal.com",
            DATABASE_SSL: "true",
            MAIL_FROM: "Deal Empire <no-reply@dealempire.app>",
            AUTH_DATABASE_URL: baseEnvVars.DATABASE_URL,
            ADMIN_DATABASE_URL: "postgresql://database_admin:x@127.0.0.1/app_db",
        });
        expect(issues).toEqual([
            "ADMIN_DATABASE_URL must not be set on the API host; it is for your own SQL tools",
            "AUTH_DATABASE_URL must connect as database_authentication, not the game pool's role",
        ]);
    });
    test("a production config with TLS everywhere and real values passes", () => {
        const production = {
            ...baseEnvVars,
            NODE_ENV: "production",
            TURNSTILE_SECRET_KEY: "turnstile-secret",
            CORS_ORIGINS: "https://dealempire.app",
            PUBLIC_URL: "https://empiredeal.com",
            DATABASE_SSL: "true",
            MAIL_FROM: "Deal Empire <no-reply@dealempire.app>",
        };
        expect(loadEnv(production).NODE_ENV).toBe("production");
        expect(
            issuesFor({ ...production, MAIL_FROM: "Deal Empire <onboarding@resend.dev>" })
        ).toContain("MAIL_FROM must be a verified sender on your domain in production");
    });
});
