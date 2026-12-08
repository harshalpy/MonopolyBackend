-- Durable room documents, chat history, and in-progress match snapshots for Redis restore.

CREATE TABLE IF NOT EXISTS "rooms" (
    "code" text PRIMARY KEY NOT NULL,
    "host_id" text NOT NULL,
    "status" text NOT NULL,
    "settings" jsonb NOT NULL,
    "seats" jsonb NOT NULL,
    "match_id" uuid,
    "coin_table" jsonb,
    "version" integer NOT NULL,
    "created_at" timestamp with time zone NOT NULL,
    "updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "rooms_status_updated_idx" ON "rooms" ("status", "updated_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "room_messages" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "room_code" text NOT NULL,
    "match_id" uuid,
    "seat" integer NOT NULL,
    "player_id" text NOT NULL,
    "name" text NOT NULL,
    "text" text NOT NULL,
    "at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "room_messages_room_at_idx" ON "room_messages" ("room_code", "at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "live_matches" (
    "match_id" uuid PRIMARY KEY NOT NULL,
    "room_code" text NOT NULL,
    "version" integer NOT NULL,
    "event_count" integer DEFAULT 0 NOT NULL,
    "record" jsonb NOT NULL,
    "updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "live_match_events" (
    "match_id" uuid NOT NULL,
    "seq" integer NOT NULL,
    "type" text NOT NULL,
    "payload" jsonb NOT NULL,
    "at" timestamp with time zone NOT NULL,
    CONSTRAINT "live_match_events_match_id_live_matches_match_id_fk"
        FOREIGN KEY ("match_id") REFERENCES "live_matches"("match_id") ON DELETE cascade,
    CONSTRAINT "live_match_events_match_id_seq_pk" PRIMARY KEY ("match_id", "seq")
);
--> statement-breakpoint

-- Grants: system owns live ops (incl. DELETE for snapshot cleanup); players may read their chat later.
GRANT SELECT, INSERT, UPDATE, DELETE ON rooms, room_messages, live_matches, live_match_events
    TO database_backend;
GRANT SELECT ON rooms, room_messages TO database_admin;
GRANT SELECT ON room_messages TO database_user;

ALTER TABLE rooms ENABLE ROW LEVEL SECURITY;
ALTER TABLE room_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE live_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE live_match_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY system_all ON rooms FOR ALL TO database_backend
    USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON room_messages FOR ALL TO database_backend
    USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON live_matches FOR ALL TO database_backend
    USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));
CREATE POLICY system_all ON live_match_events FOR ALL TO database_backend
    USING ((SELECT app.is_system())) WITH CHECK ((SELECT app.is_system()));

CREATE POLICY admin_read ON rooms FOR SELECT TO database_admin USING (true);
CREATE POLICY admin_read ON room_messages FOR SELECT TO database_admin USING (true);

-- Players may read messages they sent (WS history still uses system).
CREATE POLICY own_chat_read ON room_messages FOR SELECT TO database_user
    USING (player_id = (SELECT app.user_id()::text));
