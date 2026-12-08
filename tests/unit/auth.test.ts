import request from "supertest";
import { buildTestApp } from "../helpers";
import { describe, expect, test } from "bun:test";
import { advancedOptions, trustedOriginsFor, enabledSocialProviders } from "@/modules/auth/auth";
import {
    emailLogoSrc,
    resetPasswordEmail,
    verifyEmailEmail,
    publicVerifyEmailUrl,
    publicResetPasswordUrl,
} from "@/modules/auth/auth-emails";

describe("GET /api/v1/auth/providers", () => {
    test("lists email and password plus the configured social providers", async () => {
        const app = buildTestApp({ socialProviders: ["google"] });
        const res = await request(app).get("/api/v1/auth/providers").expect(200);
        expect(res.body).toEqual({ emailPassword: true, social: ["google"] });
        expect(res.headers["cache-control"]).toBe("no-store");
    });
    test("lists no social providers when none are configured", async () => {
        const res = await request(buildTestApp()).get("/api/v1/auth/providers").expect(200);
        expect(res.body.social).toEqual([]);
    });
});
describe("trustedOriginsFor", () => {
    const sites = ["http://localhost:8000"];
    test("trusts the sites, the app scheme, and Expo Go links outside production", () => {
        expect(trustedOriginsFor({ NODE_ENV: "development", CORS_ORIGINS: sites })).toEqual([
            "http://localhost:8000",
            "dealempire://",
            "dealempire://**",
            "exp://",
            "exp://**",
        ]);
    });
    test("drops Expo Go links in production", () => {
        const origins = trustedOriginsFor({ NODE_ENV: "production", CORS_ORIGINS: sites });
        expect(origins).toContain("dealempire://");
        expect(origins.some((origin) => origin.startsWith("exp://"))).toBe(false);
    });
});
describe("advancedOptions", () => {
    test("trusts forwarded IP headers only behind a counted proxy", () => {
        expect(advancedOptions({ TRUST_PROXY_HOPS: 0 }).trustedProxyHeaders).toBe(false);
        expect(advancedOptions({ TRUST_PROXY_HOPS: 1 }).trustedProxyHeaders).toBe(true);
    });
});
describe("Better Auth routes", () => {
    test("pass the original URL, method, and body through and relay the response", async () => {
        const seen: {
            url: string;
            method: string;
            body: string;
        }[] = [];
        const app = buildTestApp({
            handleAuthRequest: async (req) => {
                seen.push({ url: req.url, method: req.method, body: await req.text() });
                return Response.json(
                    { ok: true },
                    {
                        status: 201,
                        headers: { "Set-Cookie": "deal-empire.session_token=x; HttpOnly" },
                    }
                );
            },
        });
        const res = await request(app)
            .post("/api/v1/auth/sign-in/email")
            .send({ email: "felix@example.test", password: "not-a-real-password" })
            .expect(201);
        expect(res.body).toEqual({ ok: true });
        expect(res.headers["set-cookie"]?.[0]).toContain("HttpOnly");
        expect(seen).toHaveLength(1);
        expect(new URL(seen[0]?.url ?? "").pathname).toBe("/api/v1/auth/sign-in/email");
        expect(seen[0]?.method).toBe("POST");
        expect(JSON.parse(seen[0]?.body ?? "{}")).toEqual({
            email: "felix@example.test",
            password: "not-a-real-password",
        });
    });
    test("leave unrelated paths to the standard 404", async () => {
        const res = await request(buildTestApp()).get("/api/v1/nope").expect(404);
        expect(res.body.error.code).toBe("NOT_FOUND");
    });
});
describe("enabledSocialProviders", () => {
    test("turns Google on only when its client ID is set", () => {
        expect(enabledSocialProviders({ GOOGLE_CLIENT_ID: "id" })).toEqual(["google"]);
        expect(enabledSocialProviders({ GOOGLE_CLIENT_ID: undefined })).toEqual([]);
    });
});
describe("publicVerifyEmailUrl", () => {
    test("rewrites Better Auth's API path to the public /auth/verify-email link", () => {
        expect(
            publicVerifyEmailUrl(
                "https://www.playempiredeal.com/api/v1/auth/verify-email?token=abc&callbackURL=%2Fplay"
            )
        ).toBe("https://www.playempiredeal.com/auth/verify-email?token=abc&callbackURL=%2Fplay");
    });
    test("leaves unrelated URLs alone", () => {
        expect(
            publicVerifyEmailUrl("https://www.playempiredeal.com/reset-password?token=abc")
        ).toBe("https://www.playempiredeal.com/reset-password?token=abc");
    });
});
describe("publicResetPasswordUrl", () => {
    test("rewrites Better Auth's API path to the public /auth/reset-password link", () => {
        expect(
            publicResetPasswordUrl(
                "https://www.playempiredeal.com/api/v1/auth/reset-password/1kruhn5Gm1hOi3KRK7a7gh8h?callbackURL=%2Freset-password"
            )
        ).toBe(
            "https://www.playempiredeal.com/auth/reset-password/1kruhn5Gm1hOi3KRK7a7gh8h?callbackURL=%2Freset-password"
        );
    });
    test("leaves frontend callback URLs alone", () => {
        expect(
            publicResetPasswordUrl("https://www.playempiredeal.com/reset-password?token=abc")
        ).toBe("https://www.playempiredeal.com/reset-password?token=abc");
    });
});
describe("verify email", () => {
    const user = { name: "Felix", email: "felix@example.test" };
    test("emails the public /auth/verify-email path, not the API path", () => {
        const email = verifyEmailEmail(
            user,
            "http://localhost:8000/api/v1/auth/verify-email?token=abc&callbackURL=%2F"
        );
        expect(email.text).toContain(
            "http://localhost:8000/auth/verify-email?token=abc&callbackURL=%2F"
        );
        expect(email.text).not.toContain("/api/v1/auth/verify-email");
        expect(email.html).toContain(
            'href="http://localhost:8000/auth/verify-email?token=abc&#38;callbackURL=%2F"'
        );
    });
});
describe("password reset email", () => {
    const user = { name: "Felix <b>Fox</b>", email: "felix@example.test" };
    const url =
        "http://localhost:8000/api/v1/auth/reset-password/abc?callbackURL=%2Freset-password&x=1";
    const publicUrl =
        "http://localhost:8000/auth/reset-password/abc?callbackURL=%2Freset-password&x=1";
    test("emails the public /auth/reset-password path, not the API path", () => {
        const email = resetPasswordEmail(user, url);
        expect(email.to).toBe("felix@example.test");
        expect(email.subject).toBe("Reset your Deal Empire password");
        expect(email.text).toContain(publicUrl);
        expect(email.text).not.toContain("/api/v1/auth/reset-password");
        expect(email.html).toContain("Felix &#60;b&#62;Fox&#60;/b&#62;");
        expect(email.html).toContain("&#38;x=1");
        expect(email.html).toContain(
            'href="http://localhost:8000/auth/reset-password/abc?callbackURL=%2Freset-password&#38;x=1"'
        );
        expect(email.html).toContain("Choose a new password");
        expect(email.html).toContain("Deal Empire");
        expect(email.html).toContain('src="data:image/png;base64,');
        expect(email.html).not.toContain("cid:");
        expect(email.html).not.toContain("height:4px;background-color:#e8b65a");
        expect(email.html).toContain("felix@example.test");
        expect(email.attachments).toBeUndefined();
    });
    test("uses a hosted logo URL when provided", () => {
        const email = resetPasswordEmail(user, url, "https://cdn.example.test/logo.png");
        expect(email.html).toContain('src="https://cdn.example.test/logo.png"');
        expect(email.html).not.toContain("data:image/png");
    });
});
describe("emailLogoSrc", () => {
    test("inlines the mark on loopback so local verify emails still show a logo", () => {
        const src = emailLogoSrc({
            HOST: "127.0.0.1",
            CORS_ORIGINS: ["http://localhost:8000", "http://127.0.0.1:8000"],
        });
        expect(src.startsWith("data:image/png;base64,")).toBe(true);
    });
    test("uses the CORS origin matching HOST for a public site", () => {
        expect(
            emailLogoSrc({
                HOST: "www.playempiredeal.com",
                CORS_ORIGINS: ["https://playempiredeal.com", "https://www.playempiredeal.com"],
            })
        ).toBe("https://www.playempiredeal.com/brand/logo-mark.png");
    });
    test("falls back to the first CORS origin when HOST is a bind address", () => {
        expect(
            emailLogoSrc({
                HOST: "0.0.0.0",
                CORS_ORIGINS: ["https://playempiredeal.com", "https://www.playempiredeal.com"],
            })
        ).toBe("https://playempiredeal.com/brand/logo-mark.png");
    });
});
