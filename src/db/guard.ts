import { sql } from "drizzle-orm";
import type { Database } from "./client";
import type { Logger } from "@/lib/logger";

interface RoleRow extends Record<string, unknown> {
    rolname: string;
    rolsuper: boolean;
    rolbypassrls: boolean;
    owns_tables: boolean;
    neon_superuser: boolean;
}

interface RoleReport {
    role: string;
    privileges: string[];
}

async function inspectRole(db: Database): Promise<RoleReport> {
    const { rows } = await db.execute<RoleRow>(sql`
        select r.rolname,
               r.rolsuper,
               r.rolbypassrls,
               exists (select 1 from pg_tables where tableowner = current_user) as owns_tables,
               exists (select 1 from pg_roles s
                       where s.rolname = 'neon_superuser'
                         and pg_has_role(current_user, s.oid, 'MEMBER')) as neon_superuser
        from pg_roles r where r.rolname = current_user
    `);
    const row = rows[0];
    if (!row) throw new Error("Database role lookup returned no row");
    const flags: [boolean, string][] = [
        [row.rolsuper, "superuser"],
        [row.rolbypassrls, "bypassrls"],
        [row.owns_tables, "owns tables"],
        [row.neon_superuser, "neon_superuser member"],
    ];
    return { role: row.rolname, privileges: flags.filter(([on]) => on).map(([, name]) => name) };
}

export class PrivilegedRoleError extends Error {
    constructor(
        readonly pool: string,
        readonly role: string
    ) {
        super(`The ${pool} pool connects as privileged role ${role}`);
        this.name = "PrivilegedRoleError";
    }
}

interface GuardOptions {
    production: boolean;
    logger: Logger;
}

export async function guardDatabaseRoles(
    pools: {
        name: string;
        db: Database;
    }[],
    { production, logger }: GuardOptions
): Promise<void> {
    for (const { name, db } of pools) {
        const report = await inspectRole(db).catch((error: unknown) => {
            if (production) throw error;
            const message = error instanceof Error ? error.message : "unknown error";
            logger.warn({ pool: name, err: { message } }, "Database role check skipped");
            return null;
        });
        if (!report || report.privileges.length === 0) continue;
        const { role, privileges } = report;
        logger[production ? "fatal" : "warn"](
            { pool: name, role, privileges },
            "Database pool connects as a role that skips row-level security (docs/RLS.md)"
        );
        if (production) throw new PrivilegedRoleError(name, role);
    }
}
