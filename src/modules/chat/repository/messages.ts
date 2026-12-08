import { desc, eq } from "drizzle-orm";
import { withSystem } from "@/db/context";
import { roomMessages } from "@/db/schema";
import type { Database } from "@/db/client";
import { withTimeout } from "@/lib/with-timeout";

export interface StoredChatMessage {
    id: string;
    roomCode: string;
    matchId: string | null;
    seat: number;
    playerId: string;
    name: string;
    text: string;
    at: string;
}

export interface ChatMessageRepository {
    append: (message: Omit<StoredChatMessage, "id">) => Promise<StoredChatMessage>;
    recent: (roomCode: string, limit: number) => Promise<StoredChatMessage[]>;
}

export function createChatMessageRepository(db: Database): ChatMessageRepository {
    return {
        async append(message) {
            const rows = await withTimeout(
                withSystem(db, "chat.append", (tx) =>
                    tx
                        .insert(roomMessages)
                        .values({
                            roomCode: message.roomCode,
                            matchId: message.matchId,
                            seat: message.seat,
                            playerId: message.playerId,
                            name: message.name,
                            text: message.text,
                            at: new Date(message.at),
                        })
                        .returning()
                ),
                5000,
                "Chat append"
            );
            const row = rows[0];
            if (!row) throw new Error("Chat append returned no row");
            return {
                id: row.id,
                roomCode: row.roomCode,
                matchId: row.matchId,
                seat: row.seat,
                playerId: row.playerId,
                name: row.name,
                text: row.text,
                at: row.at.toISOString(),
            };
        },
        async recent(roomCode, limit) {
            const rows = await withTimeout(
                withSystem(db, "chat.recent", (tx) =>
                    tx
                        .select()
                        .from(roomMessages)
                        .where(eq(roomMessages.roomCode, roomCode))
                        .orderBy(desc(roomMessages.at))
                        .limit(limit)
                ),
                5000,
                "Chat recent"
            );
            return rows
                .map((row) => ({
                    id: row.id,
                    roomCode: row.roomCode,
                    matchId: row.matchId,
                    seat: row.seat,
                    playerId: row.playerId,
                    name: row.name,
                    text: row.text,
                    at: row.at.toISOString(),
                }))
                .reverse();
        },
    };
}

export function createMemoryChatMessageRepository(): ChatMessageRepository {
    const rows: StoredChatMessage[] = [];
    return {
        append(message) {
            const stored = { id: crypto.randomUUID(), ...message };
            rows.push(stored);
            return Promise.resolve(stored);
        },
        recent(roomCode, limit) {
            return Promise.resolve(rows.filter((row) => row.roomCode === roomCode).slice(-limit));
        },
    };
}
