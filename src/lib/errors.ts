export type ErrorCode =
    | "NOT_FOUND"
    | "INTERNAL_ERROR"
    | "VALIDATION_ERROR"
    | "UNAUTHORIZED"
    | "FORBIDDEN"
    | "RATE_LIMITED"
    | "CONFLICT"
    | "ILLEGAL_MOVE"
    | "ROOM_NOT_FOUND"
    | "ROOM_FULL"
    | "ROOM_STARTED"
    | "ROOM_KICKED"
    | "ROOM_UNAVAILABLE"
    | "EMAIL_NOT_VERIFIED"
    | "PAYLOAD_TOO_LARGE"
    | "UNSUPPORTED_MEDIA_TYPE"
    | "PLAYERS_NOT_READY"
    | "NOT_ENOUGH_COINS"
    | "COIN_TABLES_OFF";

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

    static unauthorized(message = "Sign in first"): AppError {
        return new AppError(401, "UNAUTHORIZED", message);
    }

    static forbidden(message = "You can't do that here"): AppError {
        return new AppError(403, "FORBIDDEN", message);
    }

    static conflict(message: string): AppError {
        return new AppError(409, "CONFLICT", message);
    }
}
