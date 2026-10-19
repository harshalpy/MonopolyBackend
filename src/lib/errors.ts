export type ErrorCode = "NOT_FOUND" | "INTERNAL_ERROR";

export interface ErrorResponseBody {
    error: {
        code: ErrorCode;
        message: string;
        requestId: string;
    };
}

export class AppError extends Error {
    readonly status: number;
    readonly code: ErrorCode;

    constructor(status: number, code: ErrorCode, message: string) {
        super(message);
        this.name = "AppError";
        this.status = status;
        this.code = code;
    }

    static notFound(message = "Resource not found"): AppError {
        return new AppError(404, "NOT_FOUND", message);
    }
}
