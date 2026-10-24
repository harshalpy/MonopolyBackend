import { defineConfig } from "drizzle-kit";

const databaseUrl = (process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL)?.replace(
    /([?&]sslmode=)(prefer|require|verify-ca)\b/,
    "$1verify-full"
);

if (!databaseUrl) {
    throw new Error(
        "DATABASE_URL is not set. Copy .env.example to .env and set it before running drizzle-kit."
    );
}

export default defineConfig({
    dialect: "postgresql",
    schema: "./src/db/schema/index.ts",
    out: "./src/db/migrations",
    dbCredentials: { url: databaseUrl },
    casing: "snake_case",
    strict: true,
    verbose: true,
    migrations: {
        table: "__drizzle_migrations",
        schema: "drizzle",
    },
});
