import { sql } from "drizzle-orm";
import type { Database } from "./client";

export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export function withUser<T>(db: Database, userId: string, fn: (tx: Tx) => Promise<T>) {
    return db.transaction(async (tx) => {
        await tx.execute(sql`set local role database_user`);
        await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
        return fn(tx);
    });
}

export function withSystem<T>(db: Database, reason: string, fn: (tx: Tx) => Promise<T>) {
    return db.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.ctx', 'system', true)`);
        await tx.execute(sql`select set_config('application_name', ${`system:${reason}`}, true)`);
        return fn(tx);
    });
}

export function withAdmin<T>(db: Database, adminId: string, fn: (tx: Tx) => Promise<T>) {
    return db.transaction(async (tx) => {
        await tx.execute(sql`set local role database_admin`);
        await tx.execute(sql`select set_config('app.admin_id', ${adminId}, true)`);
        return fn(tx);
    });
}

interface Reader {
    viewerId: string | null;
    subjectId: string;
    reason: string;
}

export function withReader<T>(db: Database, reader: Reader, fn: (tx: Tx) => Promise<T>) {
    return reader.viewerId === reader.subjectId
        ? withUser(db, reader.subjectId, fn)
        : withSystem(db, reader.reason, fn);
}
