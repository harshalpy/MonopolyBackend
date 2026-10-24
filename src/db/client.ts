import { Pool } from "pg";
import { sql } from "drizzle-orm";
import * as schema from "./schema";
import type { Logger } from "@/lib/logger";
import { withTimeout } from "@/lib/with-timeout";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";

export type Database = NodePgDatabase<typeof schema>;

export interface DatabaseHandle {
    db: Database;
    ping: (timeoutMs?: number) => Promise<void>;
    close: () => Promise<void>;
}

export interface DatabaseOptions {
    url: string;
    poolMax: number;
    ssl: boolean;
    name: string;
}

const strictSsl = (url: string) =>
    url.replace(/([?&]sslmode=)(prefer|require|verify-ca)\b/, "$1verify-full");

export function createDatabase(options: DatabaseOptions, logger: Logger): DatabaseHandle {
    const pool = new Pool({
        connectionString: strictSsl(options.url),
        max: options.poolMax,
        ssl: options.ssl ? { rejectUnauthorized: true } : false,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
        statement_timeout: 15000,
        query_timeout: 20000,
        idle_in_transaction_session_timeout: 15000,
        application_name: options.name,
    });
    pool.on("error", (error) => {
        logger.error(
            {
                pool: options.name,
                err: {
                    message: error.message,
                    code: (
                        error as {
                            code?: string;
                        }
                    ).code,
                },
            },
            "Idle PostgreSQL client error"
        );
    });
    const db = drizzle({ client: pool, schema, casing: "snake_case" });
    let closing: Promise<void> | undefined;
    return {
        db,
        async ping(timeoutMs = 2000) {
            await withTimeout(db.execute(sql`select 1`), timeoutMs, "Database ping");
        },
        close() {
            closing ??= pool.end();
            return closing;
        },
    };
}
