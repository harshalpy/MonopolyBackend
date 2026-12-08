import { text, jsonb, integer, pgTable, timestamp, primaryKey } from "drizzle-orm/pg-core";

export const platformConfig = pgTable(
    "platform_config",
    {
        key: text().notNull(),
        scope: text().notNull().default("global"),
        value: jsonb().notNull(),
        description: text().notNull(),
        version: integer().notNull().default(1),
        updatedBy: text().notNull().default("migration"),
        updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [primaryKey({ columns: [table.key, table.scope] })]
);
