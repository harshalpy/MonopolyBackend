import { describe, expect, test } from "bun:test";

import { EnvValidationError, loadEnv } from "@/config/env";

import { baseEnvVars } from "../helpers";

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
});
