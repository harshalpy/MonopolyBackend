import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";

import { pinoHttp, type HttpLogger } from "pino-http";

import type { Logger } from "@/lib/logger";

const REQUEST_ID_HEADER = "x-request-id";
const SAFE_REQUEST_ID = /^[A-Za-z0-9._:-]{8,128}$/;
const QUIET_PATHS = new Set(["/health"]);

function pathOf(req: IncomingMessage): string {
    return (req.url ?? "/").split("?", 1)[0] ?? "/";
}

export function requestLogger(logger: Logger): HttpLogger {
    return pinoHttp({
        logger,
        genReqId(req, res) {
            const incoming = req.headers[REQUEST_ID_HEADER];
            const id =
                typeof incoming === "string" && SAFE_REQUEST_ID.test(incoming)
                    ? incoming
                    : randomUUID();
            res.setHeader("X-Request-Id", id);
            return id;
        },
        autoLogging: { ignore: (req) => QUIET_PATHS.has(pathOf(req)) },
        customLogLevel(_req, res, error) {
            if (error || res.statusCode >= 500) return "error";
            if (res.statusCode >= 400) return "warn";
            return "info";
        },
        serializers: {
            req: (req: { id: unknown; method: string; raw: IncomingMessage }) => ({
                id: req.id,
                method: req.method,
                path: pathOf(req.raw),
            }),
            res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
        },
    });
}
