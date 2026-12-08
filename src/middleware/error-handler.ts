import { ZodError } from "zod";
import { loggableError } from "@/lib/loggable-error";
import { AppError, type ErrorResponseBody } from "@/lib/errors";
import type { ErrorRequestHandler, RequestHandler } from "express";

interface BodyParserError {
    status: number;
    type: string;
}

const isBodyParserError = (error: unknown): error is BodyParserError =>
    error instanceof Error &&
    "type" in error &&
    typeof error.type === "string" &&
    "status" in error &&
    typeof error.status === "number";

function fromBodyParser({ status, type }: BodyParserError): AppError | null {
    if (status === 413)
        return new AppError(413, "PAYLOAD_TOO_LARGE", "The request body is too large");
    if (status === 415)
        return new AppError(415, "UNSUPPORTED_MEDIA_TYPE", "Send the body as UTF-8 JSON");
    if (type === "entity.parse.failed")
        return new AppError(400, "VALIDATION_ERROR", "The request body isn't valid JSON");
    if (status === 400)
        return new AppError(400, "VALIDATION_ERROR", "The request body was incomplete");
    return null;
}

function toAppError(error: unknown): AppError {
    if (error instanceof AppError) return error;
    if (error instanceof ZodError) {
        const issue = error.issues[0];
        const where = issue && issue.path.length > 0 ? issue.path.join(".") : "request";
        return new AppError(400, "VALIDATION_ERROR", `${where}: ${issue?.message ?? "is invalid"}`);
    }
    const parsed = isBodyParserError(error) ? fromBodyParser(error) : null;
    return parsed ?? new AppError(500, "INTERNAL_ERROR", "An unexpected error occurred");
}

export const notFoundHandler: RequestHandler = (req, _res, next) => {
    next(AppError.notFound(`Route ${req.method} ${req.path} not found`));
};

export const errorHandler: ErrorRequestHandler = (error: unknown, req, res, next) => {
    if (res.headersSent) {
        next(error);
        return;
    }
    const appError = toAppError(error);
    if (appError.status >= 500) {
        req.log.error({ err: loggableError(error) }, "Unhandled error while processing request");
    } else if (isBodyParserError(error)) {
        req.log.warn({ status: appError.status, type: error.type }, "Request body refused");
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
