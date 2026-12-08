import { users } from "./auth";
import { text, uuid, index, integer, pgTable, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const currencyLedger = pgTable(
    "currency_ledger",
    {
        id: uuid().primaryKey().defaultRandom(),
        userId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        currency: text().notNull().default("coins"),
        delta: integer().notNull(),
        reason: text().notNull(),
        referenceId: text().notNull(),
        createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [
        uniqueIndex("currency_ledger_once_idx").on(
            table.userId,
            table.currency,
            table.reason,
            table.referenceId
        ),
        index("currency_ledger_balance_idx").on(table.userId, table.currency, table.delta),
    ]
);
