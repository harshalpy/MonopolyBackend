import { users } from "./auth";
import {
    text,
    uuid,
    index,
    jsonb,
    boolean,
    integer,
    pgTable,
    timestamp,
    primaryKey,
} from "drizzle-orm/pg-core";

export const dailyResults = pgTable(
    "daily_results",
    {
        userId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        day: text().notNull(),
        attempts: integer().notNull(),
        solved: boolean().notNull().default(false),
        solvedAttempt: integer(),
        solvedMs: integer(),
        line: jsonb().$type<string[]>(),
        coins: integer().notNull().default(0),
        reward: jsonb().$type<{
            base: number;
            speed: number;
            streak: number;
            shield: boolean;
            streakDay: number;
            coins: number;
        }>(),
        updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [
        primaryKey({ columns: [table.userId, table.day] }),
        index("daily_results_board_idx").on(
            table.day,
            table.solved,
            table.solvedAttempt,
            table.solvedMs
        ),
    ]
);
