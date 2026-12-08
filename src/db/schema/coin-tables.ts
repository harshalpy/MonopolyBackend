import { users } from "./auth";
import { text, uuid, index, integer, pgTable, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const coinTableRatings = pgTable(
    "coin_table_ratings",
    {
        id: integer().primaryKey().generatedAlwaysAsIdentity(),
        userId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        matchId: text().notNull(),
        rating: integer().notNull(),
        createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [
        uniqueIndex("coin_table_ratings_once_idx").on(table.userId, table.matchId),
        index("coin_table_ratings_latest_idx").on(table.userId, table.id),
    ]
);
