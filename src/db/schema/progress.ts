import { users } from "./auth";
import {
    text,
    uuid,
    jsonb,
    index,
    boolean,
    integer,
    pgTable,
    timestamp,
    primaryKey,
    uniqueIndex,
} from "drizzle-orm/pg-core";

const owner = () =>
    uuid()
        .notNull()
        .references(() => users.id, { onDelete: "cascade" });

export const playerProgress = pgTable("player_progress", {
    userId: owner().primaryKey(),
    xp: integer().notNull().default(0),
    level: integer().notNull().default(1),
    pinned: jsonb().$type<string[]>().notNull().default([]),
    trophies: integer().notNull().default(0),
    bestTrophies: integer().notNull().default(0),
    updatedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
});

export const xpLedger = pgTable(
    "xp_ledger",
    {
        id: uuid().primaryKey().defaultRandom(),
        userId: owner(),
        delta: integer().notNull(),
        reason: text().notNull(),
        referenceId: text().notNull(),
        createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [uniqueIndex("xp_ledger_once_idx").on(table.userId, table.reason, table.referenceId)]
);

export const playerCounters = pgTable(
    "player_counters",
    {
        userId: owner(),
        key: text().notNull(),
        value: integer().notNull().default(0),
    },
    (table) => [primaryKey({ columns: [table.userId, table.key] })]
);

export const playerAchievements = pgTable(
    "player_achievements",
    {
        userId: owner(),
        achievementId: text().notNull(),
        tier: integer().notNull(),
        awardedAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [primaryKey({ columns: [table.userId, table.achievementId, table.tier] })]
);

export const playerMissions = pgTable(
    "player_missions",
    {
        userId: owner(),
        period: text().notNull(),
        slot: integer().notNull(),
        missionId: text().notNull(),
        progress: integer().notNull().default(0),
        target: integer().notNull(),
        coins: integer().notNull(),
        rerolled: boolean().notNull().default(false),
        completedAt: timestamp({ withTimezone: true }),
        claimedAt: timestamp({ withTimezone: true }),
    },
    (table) => [primaryKey({ columns: [table.userId, table.period, table.slot] })]
);

export const playerLikes = pgTable(
    "player_likes",
    {
        fromUserId: owner(),
        toUserId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        day: text().notNull(),
        createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    },
    (table) => [
        primaryKey({ columns: [table.fromUserId, table.toUserId, table.day] }),
        index("player_likes_to_idx").on(table.toUserId),
        index("player_likes_from_day_idx").on(table.fromUserId, table.day),
    ]
);
