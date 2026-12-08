const SQLSTATE = /^[0-9A-Z]{5}$/;

interface DatabaseErrorFields {
    code: string;
    constraint?: unknown;
    table?: unknown;
}

const isDatabaseError = (value: unknown): value is DatabaseErrorFields =>
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    SQLSTATE.test(value.code);

export function loggableError(error: unknown): unknown {
    const cause = error instanceof Error ? error.cause : undefined;
    const db = isDatabaseError(error) ? error : isDatabaseError(cause) ? cause : null;
    if (!db) return error;
    const text = (value: unknown) => (typeof value === "string" ? value : undefined);
    return {
        type: "DatabaseError",
        code: db.code,
        constraint: text(db.constraint),
        table: text(db.table),
    };
}
