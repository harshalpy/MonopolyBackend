import type { Client } from "pg";
import { quoted, printRows, withBootstrapClient } from "./db-bootstrap";

const LOGIN_ROLES = {
    database_owner: "DATABASE_OWNER_PASSWORD",
    database_backend: "DATABASE_BACKEND_PASSWORD",
    database_authentication: "DATABASE_AUTHENTICATION_PASSWORD",
    database_admin: "DATABASE_ADMIN_PASSWORD",
} as const;

interface RoleRow {
    rolsuper: boolean;
    rolbypassrls: boolean;
    rolcreatedb: boolean;
    rolcreaterole: boolean;
}

function corrections(row: RoleRow): string[] {
    const fixes: [boolean, string][] = [
        [row.rolsuper, "NOSUPERUSER"],
        [row.rolbypassrls, "NOBYPASSRLS"],
        [row.rolcreatedb, "NOCREATEDB"],
        [row.rolcreaterole, "NOCREATEROLE"],
    ];
    return fixes.filter(([on]) => on).map(([, fix]) => fix);
}

async function upsertLoginRole(client: Client, role: string, password: string) {
    const { identifier, literal } = await quoted(client, role, password);
    const { rows } = await client.query<RoleRow>(
        "select rolsuper, rolbypassrls, rolcreatedb, rolcreaterole from pg_roles where rolname = $1",
        [role]
    );
    const existing = rows[0];
    if (!existing) {
        await client.query(
            `CREATE ROLE ${identifier} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD ${literal}`
        );
        process.stdout.write(`  created ${role}\n`);
        return;
    }
    const fixes = corrections(existing).join(" ");
    await client.query(`ALTER ROLE ${identifier} LOGIN ${fixes} PASSWORD ${literal}`);
    process.stdout.write(`  updated ${role}${fixes ? ` (${fixes})` : ""}\n`);
}

async function refuseNeonSuperuserMembers(client: Client) {
    const { rows } = await client.query<{
        rolname: string;
    }>(`
        select r.rolname from pg_roles r, pg_roles s
        where r.rolname like 'database\\_%' and s.rolname = 'neon_superuser'
          and pg_has_role(r.oid, s.oid, 'MEMBER')
    `);
    if (rows.length > 0) {
        const names = rows.map((r) => r.rolname).join(", ");
        throw new Error(`${names} can become neon_superuser; drop them and re-run (create in SQL)`);
    }
}

async function main() {
    const passwords = Object.entries(LOGIN_ROLES).map(([role, variable]) => {
        const password = process.env[variable];
        if (!password) throw new Error(`Set ${variable}`);
        return [role, password] as const;
    });
    await withBootstrapClient("db:roles", async (client) => {
        for (const [role, password] of passwords) await upsertLoginRole(client, role, password);
        await client.query(`
            DO $$ BEGIN
                IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'database_user') THEN
                    CREATE ROLE database_user NOLOGIN NOBYPASSRLS;
                END IF;
            END $$;
            GRANT database_user  TO database_backend WITH INHERIT FALSE, SET TRUE;
            GRANT database_admin TO database_backend WITH INHERIT FALSE, SET TRUE;
        `);
        const { rows } = await client.query<{
            me: string;
        }>("select current_user as me");
        if (rows[0]?.me !== "database_owner")
            await client.query("GRANT database_owner TO CURRENT_USER WITH INHERIT FALSE, SET TRUE");
        await refuseNeonSuperuserMembers(client);
        const report = await client.query<Record<string, unknown>>(`
            select rolname, rolcanlogin, rolsuper, rolbypassrls
            from pg_roles where rolname like 'database\\_%' order by 1
        `);
        printRows(report.rows);
    });
}

await main();
