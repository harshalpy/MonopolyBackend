import { resolve } from "node:path";
import type { Server } from "node:http";
import { createDatabase } from "@/db/client";
import { createLogger, type Logger } from "@/lib/logger";
import { EnvValidationError, loadEnv, type Env } from "@/config/env";
import type { ConfigService } from "@/modules/config/service/config";
import { createS3AvatarStore } from "@/modules/players/avatar-store-s3";
import { createLocalAvatarStore } from "@/modules/players/avatar-store-local";
import type {
    ConfigSubscription,
    SharedConfigRepository,
} from "@/modules/config/repository/config";

export function readEnvOrExit(): Env {
    try {
        return loadEnv();
    } catch (error) {
        if (error instanceof EnvValidationError) {
            process.stderr.write(`${error.message}\n`);
            process.exit(1);
        }
        throw error;
    }
}

export function closeServer(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => {
            if (error) reject(error);
            else resolve();
        });
        server.closeIdleConnections();
    });
}

export function shareConfig(
    repository: SharedConfigRepository,
    config: ConfigService,
    logger: Logger
): Promise<ConfigSubscription | null> {
    const warn = (what: string) => (error: unknown) => {
        const message = error instanceof Error ? error.message : "unknown error";
        logger.warn({ err: { message } }, what);
        return null;
    };
    void repository.publish().catch(warn("Config snapshot not rebuilt at startup"));
    return repository
        .subscribe(() => {
            config.invalidate();
        })
        .catch(warn("Config reload channel unavailable; instances refresh every 15 s"));
}

export function openDatabases(env: Env, logger: Logger) {
    const ssl = env.DATABASE_SSL;
    return {
        database: createDatabase(
            { url: env.DATABASE_URL, poolMax: env.DATABASE_POOL_MAX, ssl, name: "backend" },
            logger
        ),
        authDatabase: createDatabase(
            { url: env.AUTH_DATABASE_URL, poolMax: env.AUTH_DATABASE_POOL_MAX, ssl, name: "auth" },
            logger
        ),
    };
}

export function avatarStore(env: Env) {
    if (env.AVATAR_STORAGE === "local") {
        return createLocalAvatarStore(resolve(env.AVATAR_LOCAL_DIR));
    }
    const { AWS_ENDPOINT_URL_S3, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = env;
    if (!AWS_ENDPOINT_URL_S3 || !AWS_REGION || !AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY) {
        throw new Error("S3 avatar storage needs AWS_ENDPOINT_URL_S3, AWS_REGION, and credentials");
    }
    return createS3AvatarStore({
        bucket: env.AVATAR_BUCKET,
        endpoint: AWS_ENDPOINT_URL_S3,
        region: AWS_REGION,
        accessKeyId: AWS_ACCESS_KEY_ID,
        secretAccessKey: AWS_SECRET_ACCESS_KEY,
    });
}

export { createLogger };
