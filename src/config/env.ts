import { z } from "zod";

const booleanish = z
    .enum(["true", "false", "1", "0"])
    .transform((value) => value === "true" || value === "1");

function isBareOrigin(value: string): boolean {
    try {
        return new URL(value).origin === value;
    } catch {
        return false;
    }
}

const originList = z
    .string()
    .trim()
    .min(1, "must contain at least one origin")
    .transform((value) =>
        value
            .split(",")
            .map((origin) => origin.trim())
            .filter(Boolean)
    )
    .pipe(
        z.array(
            z
                .url({ protocol: /^https?$/, error: "each origin must be an http(s) URL" })
                .refine(
                    isBareOrigin,
                    "each origin must be a bare origin without a path or trailing slash"
                )
        )
    );

const envSchema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: z.string().trim().min(1).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(6060),
    DATABASE_URL: z
        .string()
        .trim()
        .refine(
            (value) => /^postgres(ql)?:\/\//.test(value),
            "must be a postgres:// or postgresql:// connection string"
        ),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    DATABASE_SSL: booleanish.default(false),
    REDIS_URL: z
        .string()
        .trim()
        .refine(
            (value) => /^rediss?:\/\//.test(value),
            "must be a redis:// or rediss:// connection string"
        ),
    CORS_ORIGINS: originList,
    LOG_LEVEL: z
        .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
        .default("info"),
    SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(10_000),
});

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
    readonly issues: readonly string[];

    constructor(issues: readonly string[]) {
        super(`Invalid environment configuration:\n  - ${issues.join("\n  - ")}`);
        this.name = "EnvValidationError";
        this.issues = issues;
    }
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
    const result = envSchema.safeParse(source);
    if (!result.success) {
        const issues = result.error.issues.map((issue) => {
            const key = issue.path.join(".") || "(root)";
            const reason = issue.code === "invalid_type" ? "is required" : issue.message;
            return `${key} ${reason}`;
        });
        throw new EnvValidationError(issues);
    }
    return result.data;
}
