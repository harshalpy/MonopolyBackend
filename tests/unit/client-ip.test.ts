import request from "supertest";
import { loadEnv } from "@/config/env";
import { describe, expect, test } from "bun:test";
import { advancedOptions } from "@/modules/auth/auth";
import { buildTestApp, baseEnvVars } from "../helpers";
import { CLIENT_IP_HEADER, clientIpMode, describeClientIpMode } from "@/middleware/client-ip";

function appWith(vars: Record<string, string> = {}) {
    const env = loadEnv({ ...baseEnvVars, ...vars });
    return buildTestApp({
        env,
        handleAuthRequest: (req) =>
            Promise.resolve(Response.json({ ip: req.headers.get(CLIENT_IP_HEADER) })),
    });
}

const ipSeenBy = async (app: ReturnType<typeof appWith>, headers: Record<string, string>) => {
    const res = await request(app).get("/api/v1/auth/ok").set(headers).expect(200);
    return (
        res.body as {
            ip: string | null;
        }
    ).ip;
};

describe("client IP for rate limits", () => {
    test("direct exposure ignores forwarded headers and any client-sent copy of ours", async () => {
        const app = appWith();
        const ip = await ipSeenBy(app, {
            "X-Forwarded-For": "203.0.113.9",
            [CLIENT_IP_HEADER]: "198.51.100.1",
        });
        expect(ip).toMatch(/127\.0\.0\.1$/);
    });
    test("behind counted proxies only the hop the proxy appended is believed", async () => {
        const app = appWith({ TRUST_PROXY_HOPS: "1" });
        const spoofed = await ipSeenBy(app, { "X-Forwarded-For": "1.2.3.4, 203.0.113.9" });
        expect(spoofed).toBe("203.0.113.9");
    });
    test("trusted proxy ranges skip every listed proxy and stop at the first client", async () => {
        const app = appWith({
            TRUST_PROXY_HOPS: "1",
            TRUSTED_PROXY_CIDRS: "127.0.0.1, 10.0.0.0/8",
        });
        const ip = await ipSeenBy(app, { "X-Forwarded-For": "1.2.3.4, 203.0.113.9, 10.1.2.3" });
        expect(ip).toBe("203.0.113.9");
    });
    test("a CDN header wins when configured, and a malformed one falls back to the socket", async () => {
        const app = appWith({ AUTH_IP_HEADER: "cf-connecting-ip" });
        expect(await ipSeenBy(app, { "CF-Connecting-IP": "203.0.113.7" })).toBe("203.0.113.7");
        expect(await ipSeenBy(app, { "CF-Connecting-IP": "not-an-ip" })).toMatch(/127\.0\.0\.1$/);
    });
    test("Better Auth reads only the header we set, and the mode is describable", () => {
        expect(advancedOptions({ TRUST_PROXY_HOPS: 0 }).ipAddress.ipAddressHeaders).toEqual([
            CLIENT_IP_HEADER,
        ]);
        const env = loadEnv({ ...baseEnvVars });
        expect(describeClientIpMode(clientIpMode(env))).toContain("socket address");
        expect(
            describeClientIpMode(clientIpMode({ ...env, AUTH_IP_HEADER: "fly-client-ip" }))
        ).toBe("header fly-client-ip");
    });
});
