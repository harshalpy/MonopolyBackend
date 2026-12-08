import type { MatchRecord } from "@/modules/game/game.types";
import type { Seat, RoomSettings, CoinTableStake } from "@/modules/rooms/rooms.types";
import {
    uuid,
    text,
    index,
    jsonb,
    integer,
    pgTable,
    timestamp,
    primaryKey,
} from "drizzle-orm/pg-core";

export const rooms = pgTable(
    "rooms",
    {
        code: text().primaryKey(),
        hostId: text().notNull(),
        status: text().notNull(),
        settings: jsonb().$type<RoomSettings>().notNull(),
        seats: jsonb().$type<Seat[]>().notNull(),
        matchId: uuid(),
        coinTable: jsonb().$type<CoinTableStake>(),
        version: integer().notNull(),
        createdAt: timestamp({ withTimezone: true }).notNull(),
        updatedAt: timestamp({ withTimezone: true }).notNull(),
    },
    (table) => [index("rooms_status_updated_idx").on(table.status, table.updatedAt)]
);

export const roomMessages = pgTable(
    "room_messages",
    {
        id: uuid().primaryKey().defaultRandom(),
        roomCode: text().notNull(),
        matchId: uuid(),
        seat: integer().notNull(),
        playerId: text().notNull(),
        name: text().notNull(),
        text: text().notNull(),
        at: timestamp({ withTimezone: true }).notNull(),
    },
    (table) => [index("room_messages_room_at_idx").on(table.roomCode, table.at)]
);

export const liveMatches = pgTable("live_matches", {
    matchId: uuid().primaryKey(),
    roomCode: text().notNull(),
    version: integer().notNull(),
    eventCount: integer().notNull().default(0),
    record: jsonb().$type<Omit<MatchRecord, "log">>().notNull(),
    updatedAt: timestamp({ withTimezone: true }).notNull(),
});

export const liveMatchEvents = pgTable(
    "live_match_events",
    {
        matchId: uuid()
            .notNull()
            .references(() => liveMatches.matchId, { onDelete: "cascade" }),
        seq: integer().notNull(),
        type: text().notNull(),
        payload: jsonb().notNull(),
        at: timestamp({ withTimezone: true }).notNull(),
    },
    (table) => [primaryKey({ columns: [table.matchId, table.seq] })]
);
