import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { AUTH_BASE_PATH } from "@/modules/auth/auth";
import { createConfigService } from "@/modules/config/service/config";
import { authRateRule, authRateGroup } from "@/modules/auth/auth-rate-limits";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const requestTo = (path: string) =>
    new Request(`http://localhost:6060${AUTH_BASE_PATH}${path}`, { method: "POST" });

describe("auth rate limits", () => {
    test("group paths the way Better Auth's built-in special rules do", () => {
        expect(authRateGroup("/sign-in/email")).toBe("signIn");
        expect(authRateGroup("/sign-in/social")).toBe("signIn");
        expect(authRateGroup("/change-password")).toBe("signIn");
        expect(authRateGroup("/sign-up/email")).toBe("signUp");
        expect(authRateGroup("/request-password-reset")).toBe("passwordReset");
        expect(authRateGroup("/forget-password")).toBe("passwordReset");
        expect(authRateGroup("/reset-password")).toBe("default");
        expect(authRateGroup("/get-session")).toBe("default");
    });
    test("default to today's Better Auth windows", async () => {
        const rule = authRateRule(
            createConfigService({ repository: configRows(), logger }),
            AUTH_BASE_PATH
        );
        expect(await rule(requestTo("/get-session"))).toEqual({ window: 10, max: 100 });
        expect(await rule(requestTo("/sign-in/email"))).toEqual({ window: 10, max: 3 });
        expect(await rule(requestTo("/sign-up/email"))).toEqual({ window: 10, max: 3 });
        expect(await rule(requestTo("/request-password-reset"))).toEqual({ window: 60, max: 3 });
    });
    test("read overrides from platform_config", async () => {
        const limits = {
            default: { window: 20, max: 50 },
            signIn: { window: 30, max: 5 },
            signUp: { window: 60, max: 2 },
            passwordReset: { window: 300, max: 1 },
        };
        const config = createConfigService({
            repository: configRows({ "auth.rateLimit": limits }),
            logger,
        });
        const rule = authRateRule(config, AUTH_BASE_PATH);
        expect(await rule(requestTo("/sign-in/email"))).toEqual(limits.signIn);
        expect(await rule(requestTo("/sign-up/email"))).toEqual(limits.signUp);
        expect(await rule(requestTo("/request-password-reset"))).toEqual(limits.passwordReset);
        expect(await rule(requestTo("/get-session"))).toEqual(limits.default);
    });
    test("ignore an invalid override and keep the defaults", async () => {
        const config = createConfigService({
            repository: configRows({ "auth.rateLimit": { default: { window: 0, max: 0 } } }),
            logger,
        });
        const rule = authRateRule(config, AUTH_BASE_PATH);
        expect(await rule(requestTo("/sign-in/email"))).toEqual({ window: 10, max: 3 });
    });
});
