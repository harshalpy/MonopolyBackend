const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

const GUARDED = [
    "DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "AUTH_DATABASE_URL",
    "ADMIN_DATABASE_URL",
    "DATABASE_BOOTSTRAP_URL",
    "REDIS_URL",
] as const;

export function assertLocalServices(env: Record<string, string | undefined> = process.env) {
    for (const key of GUARDED) {
        const value = env[key];
        if (!value) continue;
        const host = URL.parse(value)?.hostname;
        if (!host || !LOCAL_HOSTS.has(host))
            throw new Error(`${key} must point at localhost or 127.0.0.1 when running tests`);
    }
}

assertLocalServices();
