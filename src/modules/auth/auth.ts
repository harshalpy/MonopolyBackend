import * as schema from "@/db/schema";
import type { RedisClient } from "bun";
import type { Env } from "@/config/env";
import { expo } from "@better-auth/expo";
import { betterAuth } from "better-auth";
import type { Logger } from "@/lib/logger";
import type { Database } from "@/db/client";
import type { Email, Mailer } from "./mailer";
import { captcha } from "better-auth/plugins";
import { authDatabaseHooks } from "./auth-hooks";
import { authRateRule } from "./auth-rate-limits";
import { CLIENT_IP_HEADER } from "@/middleware/client-ip";
import { redisRateLimitStorage } from "./rate-limit-storage";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { ConfigService } from "@/modules/config/service/config";
import { createResetCounter } from "@/modules/auth/repository/reset-cap";
import { emailLogoSrc, verifyEmailEmail, resetPasswordEmail } from "./auth-emails";

export const AUTH_BASE_PATH = "/api/v1/auth";

type AuthEnv = Pick<
    Env,
    | "NODE_ENV"
    | "HOST"
    | "CORS_ORIGINS"
    | "BETTER_AUTH_SECRET"
    | "GOOGLE_CLIENT_ID"
    | "GOOGLE_CLIENT_SECRET"
    | "TURNSTILE_SECRET_KEY"
    | "TRUST_PROXY_HOPS"
>;

export interface AuthDependencies {
    env: AuthEnv;
    db: Database;
    redis: RedisClient;
    mailer: Mailer;
    logger: Logger;
    config: ConfigService;
    turnstileVerifyUrl?: string;
    onSessionEnded?: (userId: string) => void;
}

export type SocialProvider = "google";

export function enabledSocialProviders(env: Pick<Env, "GOOGLE_CLIENT_ID">): SocialProvider[] {
    return env.GOOGLE_CLIENT_ID ? ["google"] : [];
}

const APP_SCHEME = "dealempire";

export function trustedOriginsFor(env: Pick<Env, "NODE_ENV" | "CORS_ORIGINS">): string[] {
    const app = [`${APP_SCHEME}://`, `${APP_SCHEME}://**`];
    const expoGo = env.NODE_ENV === "production" ? [] : ["exp://", "exp://**"];
    return [...env.CORS_ORIGINS, ...app, ...expoGo];
}

export function advancedOptions(env: Pick<Env, "TRUST_PROXY_HOPS">) {
    return {
        cookiePrefix: "deal-empire",
        trustedProxyHeaders: env.TRUST_PROXY_HOPS > 0,
        ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
        database: { generateId: "uuid" as const },
    };
}

const CAPTCHA_ENDPOINTS = ["/sign-up/email", "/sign-in/email", "/request-password-reset"];

function turnstile({ env, turnstileVerifyUrl }: AuthDependencies) {
    if (!env.TURNSTILE_SECRET_KEY) return [];
    return [
        captcha({
            provider: "cloudflare-turnstile",
            secretKey: env.TURNSTILE_SECRET_KEY,
            endpoints: CAPTCHA_ENDPOINTS,
            siteVerifyURLOverride: turnstileVerifyUrl,
        }),
    ];
}

function socialProviders({ env }: AuthDependencies) {
    return env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
        ? { google: { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET } }
        : {};
}

function authMailer({ env, redis, mailer, logger, config }: AuthDependencies) {
    const logoSrc = emailLogoSrc(env);
    const resets = createResetCounter(redis);
    const send = (email: Email, kind: string) => {
        mailer.send(email).catch((error: unknown) => {
            const message = error instanceof Error ? error.message : "unknown error";
            logger.error({ kind, err: { message } }, "Auth email failed to send");
        });
        return Promise.resolve();
    };
    const underResetCap = async (address: string) => {
        const [sent, cap] = await Promise.all([
            resets.hit(address),
            config.get("auth.resetsPerEmailPerHour"),
        ]);
        if (sent <= cap) return true;
        logger.warn({ kind: "reset-password" }, "Reset email skipped: hourly cap for the address");
        return false;
    };
    return {
        verify: (
            user: {
                name: string;
                email: string;
            },
            url: string
        ) => send(verifyEmailEmail(user, url, logoSrc), "verify-email"),
        async reset(
            user: {
                name: string;
                email: string;
            },
            url: string
        ) {
            const allowed = await underResetCap(user.email).catch((error: unknown) => {
                const message = error instanceof Error ? error.message : "unknown error";
                logger.warn({ err: { message } }, "Reset cap unavailable; sending anyway");
                return true;
            });
            if (allowed) await send(resetPasswordEmail(user, url, logoSrc), "reset-password");
        },
    };
}

export function createAuth(deps: AuthDependencies) {
    const { env, db, redis, logger } = deps;
    const emails = authMailer(deps);
    return betterAuth({
        appName: "Deal Empire",
        secret: env.BETTER_AUTH_SECRET,
        basePath: AUTH_BASE_PATH,
        baseURL: {
            allowedHosts: env.CORS_ORIGINS.map((origin) => new URL(origin).host),
            fallback: env.CORS_ORIGINS[0],
            protocol: env.NODE_ENV === "production" ? "https" : "http",
        },
        trustedOrigins: trustedOriginsFor(env),
        database: drizzleAdapter(db, { provider: "pg", schema, usePlural: true }),
        user: {
            additionalFields: {
                newsletterConsent: {
                    type: "boolean",
                    required: false,
                    defaultValue: false,
                    input: true,
                },
            },
        },
        emailAndPassword: {
            enabled: true,
            autoSignIn: true,
            revokeSessionsOnPasswordReset: true,
            sendResetPassword: ({ user, url }) => emails.reset(user, url),
        },
        emailVerification: {
            sendOnSignUp: true,
            autoSignInAfterVerification: true,
            sendVerificationEmail: ({ user, url }) => emails.verify(user, url),
        },
        socialProviders: socialProviders(deps),
        databaseHooks: authDatabaseHooks({ onSessionEnded: deps.onSessionEnded }),
        account: {
            encryptOAuthTokens: true,
            accountLinking: { enabled: false },
        },
        rateLimit: {
            enabled: true,
            customStorage: redisRateLimitStorage(redis),
            customRules: { "/**": authRateRule(deps.config, AUTH_BASE_PATH) },
        },
        session: { cookieCache: { enabled: true, maxAge: 30 } },
        advanced: advancedOptions(env),
        plugins: [expo(), ...turnstile(deps)],
        telemetry: { enabled: false },
        logger: {
            log: (level, message) => {
                logger[level]({ source: "better-auth" }, message);
            },
        },
    });
}
