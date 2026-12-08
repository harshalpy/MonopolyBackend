import { AppError } from "@/lib/errors";
import { clientIpOf } from "./client-ip";
import type { Logger } from "@/lib/logger";
import type { PlayerLookup } from "@/modules/players/player";
import { routeKey, clientFingerprint } from "./rate-limit-key";
import type { RateLimitStore } from "@/redis/rate-limit-store";
import type { Request, Response, RequestHandler } from "express";
import type { ConfigService } from "@/modules/config/service/config";

const WINDOW_MS = 60000;

const SKIPPED_PATHS = new Set(["/health", "/livez", "/readyz"]);

export interface RateLimitDependencies {
    store: RateLimitStore;
    config: ConfigService;
    lookupPlayer: PlayerLookup;
    logger: Logger;
}

interface Bucket {
    key: string;
    limit: number;
}

type Subject =
    | {
          kind: "player";
          id: string;
      }
    | {
          kind: "ip";
          id: string;
      };

async function subjectOf(req: Request, lookupPlayer: PlayerLookup): Promise<Subject> {
    const player = await lookupPlayer(req.headers).catch(() => null);
    if (player) return { kind: "player", id: player.id };
    return { kind: "ip", id: clientIpOf(req) };
}

async function bucketsFor(req: Request, deps: RateLimitDependencies): Promise<Bucket[]> {
    const subject = await subjectOf(req, deps.lookupPlayer);
    const route = routeKey(req);
    const [overall, perRoute] = await Promise.all([
        deps.config.get(
            subject.kind === "player" ? "rateLimit.playerPerMinute" : "rateLimit.ipPerMinute"
        ),
        deps.config.get("rateLimit.routePerMinute"),
    ]);
    return [
        { key: `${subject.kind}:${subject.id}`, limit: overall },
        {
            key: `route:${route}:${clientFingerprint(req)}`,
            limit: perRoute.routes[route] ?? perRoute.default,
        },
    ];
}

function refuse(res: Response, resetMs: number): never {
    const retryAfter = Math.max(1, Math.ceil(resetMs / 1000));
    res.set("Retry-After", String(retryAfter));
    throw new AppError(
        429,
        "RATE_LIMITED",
        `Too many requests; try again in ${retryAfter} seconds`
    );
}

export function rateLimiter(deps: RateLimitDependencies): RequestHandler {
    return async (req, res, next) => {
        if (SKIPPED_PATHS.has(req.path)) {
            next();
            return;
        }
        const buckets = await bucketsFor(req, deps);
        let hits;
        try {
            hits = await Promise.all(buckets.map((b) => deps.store.hit(b.key, WINDOW_MS)));
        } catch (error) {
            const message = error instanceof Error ? error.message : "unknown error";
            deps.logger.warn(
                { err: { message } },
                "Rate limit store unavailable; allowing request"
            );
            next();
            return;
        }
        const over = hits
            .filter((hit, i) => hit.count > (buckets[i]?.limit ?? Infinity))
            .map((hit) => hit.resetMs);
        if (over.length > 0) refuse(res, Math.max(...over));
        next();
    };
}
