import { Client } from "pg";

function bootstrapUrl(): string {
    const url =
        process.env.DATABASE_BOOTSTRAP_URL ??
        process.env.DATABASE_URL_UNPOOLED ??
        process.env.DATABASE_URL;
    if (!url) throw new Error("Set DATABASE_BOOTSTRAP_URL (or DATABASE_URL_UNPOOLED)");
    return url.replace(/([?&]sslmode=)(prefer|require|verify-ca)\b/, "$1verify-full");
}

export async function withBootstrapClient(task: string, run: (client: Client) => Promise<void>) {
    const url = bootstrapUrl();
    const target = URL.parse(url);
    const where = `${target?.username ?? "?"}@${target?.hostname ?? "?"}${target?.pathname ?? ""}`;
    process.stdout.write(`${task}: connecting as ${where}\n`);
    const client = new Client({ connectionString: url });
    await client.connect();
    try {
        await run(client);
    } finally {
        await client.end();
    }
}

export function printRows(rows: Record<string, unknown>[]) {
    for (const row of rows) {
        const cells = Object.entries(row).map(([key, value]) => `${key}=${String(value)}`);
        process.stdout.write(`  ${cells.join("  ")}\n`);
    }
}

export async function quoted(client: Client, identifier: string, literal = "") {
    const { rows } = await client.query<{
        i: string;
        l: string;
    }>("select format('%I', $1::text) as i, format('%L', $2::text) as l", [identifier, literal]);
    const row = rows[0];
    if (!row) throw new Error("format() returned no row");
    return { identifier: row.i, literal: row.l };
}
