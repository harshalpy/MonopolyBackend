import { isIP } from "node:net";
import type { Env } from "@/config/env";
import type { Request, RequestHandler } from "express";

export const CLIENT_IP_HEADER = "x-deal-empire-client-ip";

type ClientIpEnv = Pick<Env, "AUTH_IP_HEADER" | "TRUST_PROXY_HOPS" | "TRUSTED_PROXY_CIDRS">;

export type ClientIpMode =
    | {
          kind: "header";
          header: string;
      }
    | {
          kind: "proxy";
          hops: number;
          cidrs: readonly string[];
      }
    | {
          kind: "direct";
      };

export function clientIpMode(env: ClientIpEnv): ClientIpMode {
    if (env.AUTH_IP_HEADER) return { kind: "header", header: env.AUTH_IP_HEADER };
    if (env.TRUST_PROXY_HOPS > 0)
        return { kind: "proxy", hops: env.TRUST_PROXY_HOPS, cidrs: env.TRUSTED_PROXY_CIDRS };
    return { kind: "direct" };
}

export function trustProxySetting(env: ClientIpEnv): number | string[] {
    return env.TRUSTED_PROXY_CIDRS.length > 0 ? [...env.TRUSTED_PROXY_CIDRS] : env.TRUST_PROXY_HOPS;
}

export function describeClientIpMode(mode: ClientIpMode): string {
    switch (mode.kind) {
        case "header":
            return `header ${mode.header}`;
        case "proxy":
            return mode.cidrs.length > 0
                ? `X-Forwarded-For from ${mode.cidrs.length} trusted proxy ranges`
                : `X-Forwarded-For behind ${mode.hops} proxy hops`;
        case "direct":
            return "socket address (forwarded headers ignored)";
    }
}

function resolve(req: Request, mode: ClientIpMode): string {
    const fallback = req.ip ?? req.socket.remoteAddress ?? "unknown";
    if (mode.kind !== "header") return fallback;
    const value = req.get(mode.header)?.trim() ?? "";
    return isIP(value) ? value : fallback;
}

export function clientIp(mode: ClientIpMode): RequestHandler {
    return (req, _res, next) => {
        req.headers[CLIENT_IP_HEADER] = resolve(req, mode);
        next();
    };
}

export function clientIpOf(req: Request): string {
    const value = req.headers[CLIENT_IP_HEADER];
    if (typeof value === "string" && value !== "") return value;
    return req.ip ?? req.socket.remoteAddress ?? "unknown";
}
