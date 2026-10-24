import { printRows, withBootstrapClient } from "./db-bootstrap";

const HANDOVER = `
    DO $$
    DECLARE r record;
    BEGIN
        EXECUTE format('GRANT CREATE ON DATABASE %I TO database_owner', current_database());
        GRANT USAGE, CREATE ON SCHEMA public TO database_owner WITH GRANT OPTION;
        IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'drizzle') THEN
            ALTER SCHEMA drizzle OWNER TO database_owner;
        END IF;
        FOR r IN SELECT schemaname, tablename FROM pg_tables
                WHERE schemaname IN ('public', 'drizzle') AND tableowner <> 'database_owner' LOOP
            EXECUTE format('ALTER TABLE %I.%I OWNER TO database_owner', r.schemaname, r.tablename);
        END LOOP;
        FOR r IN SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                WHERE c.relkind = 'S' AND n.nspname IN ('public', 'drizzle')
                AND c.relowner <> 'database_owner'::regrole LOOP
            EXECUTE format('ALTER SEQUENCE %I.%I OWNER TO database_owner', r.nspname, r.relname);
        END LOOP;
    END $$;
`;

await withBootstrapClient("db:owner", async (client) => {
    await client.query(HANDOVER);
    const { rows } = await client.query<Record<string, unknown>>(`
        select schemaname, tableowner, count(*)::int as tables
        from pg_tables where schemaname in ('public', 'drizzle')
        group by 1, 2 order by 1, 2
    `);
    printRows(rows);
});
