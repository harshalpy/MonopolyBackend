import { z } from "zod";
import { isIP } from "node:net";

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

const optionalText = z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().trim().min(1).optional()
);

function isCidr(value: string): boolean {
    const [address = "", prefix, ...rest] = value.split("/");
    const family = isIP(address);
    if (family === 0 || rest.length > 0) return false;
    if (prefix === undefined) return true;
    const bits = Number(prefix);
    return /^\d+$/.test(prefix) && bits <= (family === 4 ? 32 : 128);
}

const cidrList = z
    .string()
    .trim()
    .default("")
    .transform((value) =>
        value
            .split(",")
            .map((entry) => entry.trim())
            .filter(Boolean)
    )
    .pipe(z.array(z.string().refine(isCidr, "each entry must be an IP address or CIDR range")));

const headerName = z.preprocess(
    (value) => (value === "" ? undefined : value),
    z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[a-z0-9-]+$/, "must be an HTTP header name, e.g. cf-connecting-ip")
        .optional()
);

const CREDENTIAL_GROUPS = {
    "Google sign-in": ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"],
} as const;

const postgresUrl = z
    .string()
    .trim()
    .refine(
        (value) => /^postgres(ql)?:\/\//.test(value),
        "must be a postgres:// or postgresql:// connection string"
    );

const envSchema = z.object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    HOST: z.string().trim().min(1).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(6060),
    DATABASE_URL: postgresUrl,
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(8),
    AUTH_DATABASE_URL: postgresUrl,
    AUTH_DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(4),
    ADMIN_DATABASE_URL: z.preprocess(
        (value) => (value === "" ? undefined : value),
        z.string().optional()
    ),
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
    BETTER_AUTH_SECRET: z.string().trim().min(32, "must be at least 32 characters"),
    GOOGLE_CLIENT_ID: optionalText,
    GOOGLE_CLIENT_SECRET: optionalText,
    TURNSTILE_SECRET_KEY: optionalText,
    RESEND_API_KEY: z.string().trim().regex(/^re_/, "must be a Resend API key starting with re_"),
    MAIL_FROM: z.string().trim().min(3),
    WS_PORT: z.coerce.number().int().min(1).max(65_535).default(6061),
    PUBLIC_URL: z.preprocess(
        (value) => {
            if (value === undefined || value === "") return "http://127.0.0.1:6061";
            if (typeof value === "string") return value.trim().replace(/\/+$/, "");
            return value;
        },
        z
            .url({ protocol: /^https?$/, error: "must be an http(s) URL" })
            .refine(isBareOrigin, "must be a bare origin without a path or trailing slash")
    ),
    AVATAR_STORAGE: z.enum(["s3", "local"]).default("s3"),
    AVATAR_LOCAL_DIR: z.string().trim().min(1).default("data/avatars"),
    AWS_ACCESS_KEY_ID: optionalText,
    AWS_SECRET_ACCESS_KEY: optionalText,
    AWS_ENDPOINT_URL_S3: optionalText,
    AWS_REGION: optionalText,
    AVATAR_BUCKET: z.string().trim().min(3).default("assets"),
    TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
    TRUSTED_PROXY_CIDRS: cidrList,
    AUTH_IP_HEADER: headerName,
});

type ParsedEnv = z.infer<typeof envSchema>;

function publicWsUrlFrom(publicUrl: string): string {
    const url = new URL(publicUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    url.pathname = "/ws";
    url.search = "";
    url.hash = "";
    return url.href;
}

/** Docker-compose / loopback Postgres on the VPS does not need TLS. */
function isPrivateDbHost(url: string): boolean {
    try {
        const host = new URL(url).hostname;
        return host === "postgres" || host === "localhost" || host === "127.0.0.1";
    } catch {
        return false;
    }
}

function productionIssues(env: ParsedEnv): { path: keyof ParsedEnv; message: string }[] {
    const checks: [boolean, keyof ParsedEnv, string][] = [
        [
            env.TURNSTILE_SECRET_KEY === undefined,
            "TURNSTILE_SECRET_KEY",
            "is required in production so sign-up and log-in are bot-protected",
        ],
        [
            env.CORS_ORIGINS.some((origin) => !origin.startsWith("https://")),
            "CORS_ORIGINS",
            "must list only https:// origins in production",
        ],
        [
            !env.PUBLIC_URL.startsWith("https://"),
            "PUBLIC_URL",
            "must be https:// in production (PUBLIC_WS_URL is derived as wss://)",
        ],
        [
            !env.DATABASE_SSL && !isPrivateDbHost(env.DATABASE_URL),
            "DATABASE_SSL",
            "must be true for remote databases in production",
        ],
        [
            env.ADMIN_DATABASE_URL !== undefined,
            "ADMIN_DATABASE_URL",
            "must not be set on the API host; it is for your own SQL tools",
        ],
        [
            env.AUTH_DATABASE_URL === env.DATABASE_URL,
            "AUTH_DATABASE_URL",
            "must connect as database_authentication, not the game pool's role",
        ],
        [
            /replace/i.test(env.BETTER_AUTH_SECRET),
            "BETTER_AUTH_SECRET",
            "must be a real random secret in production, not the placeholder",
        ],
        [
            /example\.(com|org|net)|@localhost\b|@resend\.dev\b/i.test(env.MAIL_FROM),
            "MAIL_FROM",
            "must be a verified sender on your domain in production",
        ],
    ];
    return checks.filter(([failed]) => failed).map(([, path, message]) => ({ path, message }));
}

const refinedEnvSchema = envSchema.superRefine((env, ctx) => {
    if (env.NODE_ENV === "production") {
        for (const { path, message } of productionIssues(env))
            ctx.addIssue({ code: "custom", path: [path], message });
    }
    if (env.AVATAR_STORAGE === "s3") {
        for (const key of [
            "AWS_ACCESS_KEY_ID",
            "AWS_SECRET_ACCESS_KEY",
            "AWS_ENDPOINT_URL_S3",
            "AWS_REGION",
        ] as const) {
            if (!env[key]) {
                ctx.addIssue({
                    code: "custom",
                    path: [key],
                    message: "is required when AVATAR_STORAGE=s3",
                });
            }
        }
    }
    if (env.TRUSTED_PROXY_CIDRS.length > 0 && env.TRUST_PROXY_HOPS === 0) {
        ctx.addIssue({
            code: "custom",
            path: ["TRUSTED_PROXY_CIDRS"],
            message: "needs TRUST_PROXY_HOPS above 0 (forwarded IPs are ignored otherwise)",
        });
    }
    for (const [provider, keys] of Object.entries(CREDENTIAL_GROUPS)) {
        const missing = keys.filter((key) => env[key] === undefined);
        if (missing.length > 0 && missing.length < keys.length) {
            for (const key of missing) {
                ctx.addIssue({
                    code: "custom",
                    path: [key],
                    message: `is required when other ${provider} variables are set`,
                });
            }
        }
    }
});

export type Env = ParsedEnv & { PUBLIC_WS_URL: string };

export class EnvValidationError extends Error {
    readonly issues: readonly string[];

    constructor(issues: readonly string[]) {
        super(`Invalid environment configuration:\n  - ${issues.join("\n  - ")}`);
        this.name = "EnvValidationError";
        this.issues = issues;
    }
}

export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
    const result = refinedEnvSchema.safeParse(source);
    if (!result.success) {
        const issues = result.error.issues.map((issue) => {
            const key = issue.path.join(".") || "(root)";
            const reason = issue.code === "invalid_type" ? "is required" : issue.message;
            return `${key} ${reason}`;
        });
        throw new EnvValidationError(issues);
    }
    return { ...result.data, PUBLIC_WS_URL: publicWsUrlFrom(result.data.PUBLIC_URL) };
}
