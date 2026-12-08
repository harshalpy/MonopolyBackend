import { users } from "./auth";
import { sql } from "drizzle-orm";
import {
    uuid,
    text,
    index,
    jsonb,
    integer,
    boolean,
    pgTable,
    timestamp,
    primaryKey,
} from "drizzle-orm/pg-core";

export const matches = pgTable(
    "matches",
    {
        id: uuid().primaryKey(),
        roomCode: text().notNull(),
        reason: text().notNull(),
        winnerSeats: jsonb().$type<number[]>().notNull(),
        settings: jsonb().notNull(),
        turns: integer().notNull(),
        startedAt: timestamp({ withTimezone: true }).notNull(),
        endedAt: timestamp({ withTimezone: true }).notNull(),
        humanSeats: integer().notNull().default(0),
    },
    (table) => [index("matches_ended_at_idx").on(table.endedAt)]
);

export const matchPlayers = pgTable(
    "match_players",
    {
        matchId: uuid()
            .notNull()
            .references(() => matches.id, { onDelete: "cascade" }),
        seat: integer().notNull(),
        userId: uuid().references(() => users.id, { onDelete: "set null" }),
        displayName: text().notNull(),
        isBot: boolean().notNull(),
        won: boolean().notNull(),
        netWorth: integer().notNull(),
        completeSets: integer().notNull(),
        bank: integer().notNull(),
        steals: integer().notNull().default(0),
        vetoes: integer().notNull().default(0),
        collected: integer().notNull().default(0),
        endedAt: timestamp({ withTimezone: true }).notNull(),
        away: boolean().notNull().default(false),
    },
    (table) => [
        primaryKey({ columns: [table.matchId, table.seat] }),
        index("match_players_user_ended_idx").on(
            table.userId,
            table.endedAt.desc().nullsFirst(),
            table.matchId.desc().nullsFirst()
        ),
        index("match_players_user_totals_idx").on(table.userId),
        index("match_players_user_day_active_idx")
            .on(table.userId, table.endedAt)
            .where(sql`${table.away} = false`),
    ]
);

export const matchEvents = pgTable(
    "match_events",
    {
        matchId: uuid()
            .notNull()
            .references(() => matches.id, { onDelete: "cascade" }),
        seq: integer().notNull(),
        type: text().notNull(),
        payload: jsonb().notNull(),
        at: timestamp({ withTimezone: true }).notNull(),
    },
    (table) => [primaryKey({ columns: [table.matchId, table.seq] })]
);
