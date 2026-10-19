import type { ErrorRequestHandler, RequestHandler } from "express";

import { AppError, type ErrorResponseBody } from "@/lib/errors";

export const notFoundHandler: RequestHandler = (req, _res, next) => {
    next(AppError.notFound(`Route ${req.method} ${req.path} not found`));
};

export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
    if (res.headersSent) {
        next(error);
        return;
    }

    const appError =
        error instanceof AppError
            ? error
            : new AppError(500, "INTERNAL_ERROR", "An unexpected error occurred");
    if (appError.status >= 500) {
        req.log.error({ err: error }, "Unhandled error while processing request");
    }

    const body: ErrorResponseBody = {
        error: {
            code: appError.code,
            message: appError.message,
            requestId: typeof req.id === "string" ? req.id : "unknown",
        },
    };
    res.status(appError.status).json(body);
};
