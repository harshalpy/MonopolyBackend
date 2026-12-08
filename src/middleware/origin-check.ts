import { AppError } from "@/lib/errors";
import type { RequestHandler } from "express";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export function originCheck(allowedOrigins: readonly string[]): RequestHandler {
    return (req, _res, next) => {
        if (SAFE_METHODS.has(req.method) || !req.path.toLowerCase().startsWith("/api/v1")) {
            next();
            return;
        }
        const origin = req.get("origin");
        const allowed = origin
            ? allowedOrigins.includes(origin)
            : req.get("sec-fetch-site") !== "cross-site";
        next(allowed ? undefined : AppError.forbidden("Requests from this site aren't allowed"));
    };
}
