import type { Logger } from "@/lib/logger";
import type { ConfigRepository } from "@/modules/config/repository/config";
import {
    CONFIG_REGISTRY,
    type ConfigKey,
    type ConfigValue,
} from "@/modules/config/config.registry";

export interface ConfigService {
    get: <K extends ConfigKey>(key: K) => Promise<ConfigValue<K>>;
    invalidate: () => void;
}

interface Deps {
    repository: ConfigRepository;
    logger: Logger;
    cacheMs?: number;
    now?: () => number;
}

export function createConfigService({
    repository,
    logger,
    cacheMs = 15000,
    now = Date.now,
}: Deps): ConfigService {
    let cache: {
        at: number;
        rows: Map<string, unknown>;
    } | null = null;
    let loading: Promise<Map<string, unknown>> | null = null;
    let generation = 0;

    function rows() {
        if (cache && now() - cache.at < cacheMs) return Promise.resolve(cache.rows);
        const started = generation;
        loading ??= reload(started).finally(() => {
            if (generation === started) loading = null;
        });
        return loading;
    }

    async function reload(started: number) {
        let next: Map<string, unknown>;
        try {
            next = await repository.loadGlobal();
        } catch (error) {
            const message = error instanceof Error ? error.message : "unknown error";
            logger.error({ err: { message } }, "platform_config unavailable; using defaults");
            next = cache?.rows ?? new Map<string, unknown>();
        }
        if (generation === started) cache = { at: now(), rows: next };
        return next;
    }

    return {
        async get<K extends ConfigKey>(key: K): Promise<ConfigValue<K>> {
            const entry = CONFIG_REGISTRY[key];
            const raw = (await rows()).get(key);
            if (raw === undefined) return entry.default as ConfigValue<K>;
            const parsed = entry.schema.safeParse(raw);
            if (parsed.success) return parsed.data as ConfigValue<K>;
            logger.error({ key }, "Invalid platform_config value; using the registry default");
            return entry.default as ConfigValue<K>;
        },
        invalidate() {
            generation += 1;
            cache = null;
            loading = null;
        },
    };
}
