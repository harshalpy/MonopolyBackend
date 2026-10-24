import { uuid, text, index, boolean, pgTable, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

const timestamps = () => ({
    createdAt: timestamp({ withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp({ withTimezone: true })
        .notNull()
        .defaultNow()
        .$onUpdate(() => new Date()),
});

export const users = pgTable("users", {
    id: uuid().primaryKey().defaultRandom(),
    name: text().notNull(),
    email: text().notNull().unique(),
    emailVerified: boolean().notNull().default(false),
    image: text(),
    newsletterConsent: boolean().notNull().default(false),
    ...timestamps(),
});

export const sessions = pgTable(
    "sessions",
    {
        id: uuid().primaryKey().defaultRandom(),
        userId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        token: text().notNull().unique(),
        expiresAt: timestamp({ withTimezone: true }).notNull(),
        ipAddress: text(),
        userAgent: text(),
        ...timestamps(),
    },
    (table) => [index("sessions_user_id_idx").on(table.userId)]
);

export const accounts = pgTable(
    "accounts",
    {
        id: uuid().primaryKey().defaultRandom(),
        userId: uuid()
            .notNull()
            .references(() => users.id, { onDelete: "cascade" }),
        accountId: text().notNull(),
        providerId: text().notNull(),
        accessToken: text(),
        refreshToken: text(),
        idToken: text(),
        accessTokenExpiresAt: timestamp({ withTimezone: true }),
        refreshTokenExpiresAt: timestamp({ withTimezone: true }),
        scope: text(),
        password: text(),
        ...timestamps(),
    },
    (table) => [
        index("accounts_user_id_idx").on(table.userId),
        uniqueIndex("accounts_provider_account_uidx").on(table.providerId, table.accountId),
    ]
);

export const verifications = pgTable(
    "verifications",
    {
        id: uuid().primaryKey().defaultRandom(),
        identifier: text().notNull(),
        value: text().notNull(),
        expiresAt: timestamp({ withTimezone: true }).notNull(),
        ...timestamps(),
    },
    (table) => [index("verifications_identifier_idx").on(table.identifier)]
);
