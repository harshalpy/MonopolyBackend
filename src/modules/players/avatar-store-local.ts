import { join } from "node:path";
import { AppError } from "@/lib/errors";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import {
    AVATAR_EXTS,
    AVATAR_MAX_BYTES,
    MIME,
    avatarInboxKey,
    avatarPath,
    avatarStorageKey,
    encodeAvatarBytes,
    legacyAvatarStorageKey,
    parseAvatarName,
    parseInboxKey,
    versionOf,
    type AvatarContentType,
    type AvatarStore,
    type Ext,
} from "@/modules/players/avatar-store";

const USER_ID = /^[0-9a-f-]{36}$/i;
const UPLOAD_TTL_SEC = 600;
const EXT_OF: Record<AvatarContentType, Ext> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
};

/** Disk-backed `AvatarStore` for local/offline and VPS production (`AVATAR_STORAGE=local`). */
export function createLocalAvatarStore(dir: string): AvatarStore {
    const pathFor = (key: string) => join(dir, ...key.split("/"));
    const assertUser = (userId: string) => {
        if (!USER_ID.test(userId)) throw new AppError(400, "VALIDATION_ERROR", "Invalid player.");
    };
    const clearPublished = async (userId: string) => {
        const keys = [
            ...AVATAR_EXTS.map((ext) => avatarStorageKey(userId, ext)),
            ...AVATAR_EXTS.map((ext) => legacyAvatarStorageKey(userId, ext)),
        ];
        await Promise.all(keys.map((key) => unlink(pathFor(key)).catch(() => undefined)));
    };
    const clearInbox = async (userId: string, keep?: string) => {
        const inboxDir = join(dir, userId, "avatar", "inbox");
        const names = await readdir(inboxDir).catch(() => [] as string[]);
        await Promise.all(
            names
                .map((name) => `${userId}/avatar/inbox/${name}`)
                .filter((key) => key !== keep)
                .map((key) => unlink(pathFor(key)).catch(() => undefined))
        );
    };
    const tidyDirs = async (userId: string) => {
        for (const folder of [
            join(dir, userId, "avatar", "inbox"),
            join(dir, userId, "avatar"),
            join(dir, userId),
        ]) {
            const names = await readdir(folder).catch(() => null);
            if (names?.length === 0) await rmdir(folder).catch(() => undefined);
        }
    };
    return {
        async beginUpload(userId, contentType) {
            assertUser(userId);
            const ext = EXT_OF[contentType];
            const key = avatarInboxKey(userId, randomUUID(), ext);
            await mkdir(join(dir, userId, "avatar", "inbox"), { recursive: true });
            return {
                uploadUrl: "/api/v1/me/avatar/raw",
                headers: { "Content-Type": contentType, "X-Upload-Key": key },
                key,
                maxBytes: AVATAR_MAX_BYTES,
                expiresIn: UPLOAD_TTL_SEC,
            };
        },
        async putUpload(userId, key, bytes, contentType) {
            assertUser(userId);
            const inbox = parseInboxKey(userId, key);
            if (!inbox) throw new AppError(400, "VALIDATION_ERROR", "Invalid upload.");
            if (EXT_OF[contentType] !== inbox.ext) {
                throw new AppError(
                    400,
                    "VALIDATION_ERROR",
                    "Content type doesn't match the upload."
                );
            }
            if (bytes.length === 0 || bytes.length > AVATAR_MAX_BYTES) {
                throw new AppError(400, "VALIDATION_ERROR", "Keep the photo under 10 MB.");
            }
            await mkdir(join(dir, userId, "avatar", "inbox"), { recursive: true });
            await writeFile(pathFor(key), bytes);
        },
        async completeUpload(userId, key) {
            assertUser(userId);
            const inbox = parseInboxKey(userId, key);
            if (!inbox) throw new AppError(400, "VALIDATION_ERROR", "Invalid upload.");
            let raw: Buffer;
            try {
                raw = await readFile(pathFor(key));
            } catch {
                throw new AppError(400, "VALIDATION_ERROR", "Upload the photo before finishing.");
            }
            const avatar = await encodeAvatarBytes(userId, raw);
            await clearPublished(userId);
            await mkdir(join(dir, userId, "avatar"), { recursive: true });
            await writeFile(pathFor(avatarStorageKey(userId, avatar.ext)), avatar.bytes);
            await clearInbox(userId);
            await tidyDirs(userId);
            return avatarPath(avatar);
        },
        async read(fileName) {
            const name = parseAvatarName(fileName);
            if (!name) return null;
            for (const key of [
                avatarStorageKey(name.userId, name.ext),
                legacyAvatarStorageKey(name.userId, name.ext),
            ]) {
                try {
                    const bytes = await readFile(pathFor(key));
                    return { bytes, contentType: MIME[name.ext], version: versionOf(bytes) };
                } catch {
                    void 0;
                }
            }
            return null;
        },
        async remove(userId) {
            if (!USER_ID.test(userId)) return;
            await clearPublished(userId);
            await clearInbox(userId);
            await tidyDirs(userId);
        },
    };
}
