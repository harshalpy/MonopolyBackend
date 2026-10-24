import { describe, expect, test } from "bun:test";
import { assertLocalServices } from "../local-only";

describe("test environment guard", () => {
    test("allows local services and refuses any other host", () => {
        const local = {
            DATABASE_URL: "postgresql://app_user:not_a_real_password@127.0.0.1:5432/app_db",
            REDIS_URL: "redis://:not_a_real_password@localhost:6379",
        };
        expect(() => {
            assertLocalServices(local);
        }).not.toThrow();
        for (const remote of [
            { DATABASE_URL: "postgresql://u:p@ep-cool-name.neon.tech/neondb?sslmode=require" },
            { DATABASE_URL_UNPOOLED: "postgresql://u:p@10.0.0.5:5432/app" },
            { AUTH_DATABASE_URL: "postgresql://u:p@ep-cool-name-pooler.neon.tech/neondb" },
            { ADMIN_DATABASE_URL: "postgresql://u:p@ep-cool-name.neon.tech/neondb" },
            { DATABASE_BOOTSTRAP_URL: "postgresql://u:p@ep-cool-name.neon.tech/neondb" },
            { REDIS_URL: "rediss://default:p@cache.upstash.io:6379" },
        ])
            expect(() => {
                assertLocalServices({ ...local, ...remote });
            }).toThrow("must point at localhost");
    });
    test("the error names the variable, never its value", () => {
        const secret = "postgresql://u:super-secret@db.example.com/app";
        const error = (() => {
            try {
                assertLocalServices({ DATABASE_URL: secret });
            } catch (caught) {
                return caught;
            }
            return null;
        })();
        expect(String(error)).toContain("DATABASE_URL");
        expect(String(error)).not.toContain("super-secret");
    });
});
