import { Pool } from "pg";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";

import type { Env } from "@/config/env";
import type { Logger } from "@/lib/logger";
import { withTimeout } from "@/lib/with-timeout";

import * as schema from "./schema";

type Database = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
    db: Database;
    ping: (timeoutMs?: number) => Promise<void>;
    close: () => Promise<void>;
}

export function createDatabase(
    env: Pick<Env, "DATABASE_URL" | "DATABASE_POOL_MAX" | "DATABASE_SSL">,
    logger: Logger
): DatabaseHandle {
    const pool = new Pool({
        connectionString: env.DATABASE_URL,
        max: env.DATABASE_POOL_MAX,
        ssl: env.DATABASE_SSL ? { rejectUnauthorized: true } : false,
        connectionTimeoutMillis: 5_000,
        idleTimeoutMillis: 30_000,
        application_name: "backend",
    });

    pool.on("error", (error) => {
        logger.error(
            { err: { message: error.message, code: (error as { code?: string }).code } },
            "Idle PostgreSQL client error"
        );
    });

    const db = drizzle({ client: pool, schema, casing: "snake_case" });
    let closing: Promise<void> | undefined;

    return {
        db,
        async ping(timeoutMs = 2_000) {
            await withTimeout(db.execute(sql`select 1`), timeoutMs, "Database ping");
        },
        close() {
            closing ??= pool.end();
            return closing;
        },
    };
}
