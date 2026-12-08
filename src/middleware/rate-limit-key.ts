import type { Request } from "express";
import { clientIpOf } from "./client-ip";
import { createHash } from "node:crypto";

const MAX_USER_AGENT = 256;

export function clientFingerprint(req: Request): string {
    const ip = clientIpOf(req);
    const agent = (req.get("user-agent") ?? "").slice(0, MAX_USER_AGENT);
    return createHash("sha256").update(`${ip}\n${agent}`).digest("hex").slice(0, 32);
}

const ROUTE_WORDS = new Set([
    "avatar",
    "public",
    "wallet",
    "status",
    "ticket",
    "config",
    "reroll",
    "intent",
    "google",
    "social",
]);

const isRoomCode = (segment: string) =>
    /^[a-z0-9]{6}$/i.test(segment) && !ROUTE_WORDS.has(segment.toLowerCase());

const isParam = (segment: string) =>
    /^[0-9a-f-]{36}(\.\w+)?$/i.test(segment) ||
    (/\d/.test(segment) && segment.length >= 4) ||
    isRoomCode(segment);

export function routeKey(req: Request): string {
    const path = req.path
        .split("/")
        .map((segment) => (isParam(segment) ? ":id" : segment))
        .join("/")
        .replace(/\/+$/, "");
    return `${req.method} ${path || "/"}`;
}
