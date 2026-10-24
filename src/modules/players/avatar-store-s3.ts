import { AppError } from "@/lib/errors";
import { randomUUID } from "node:crypto";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
    S3Client,
    NoSuchKey,
    NoSuchBucket,
    GetObjectCommand,
    PutObjectCommand,
    DeleteObjectsCommand,
    HeadObjectCommand,
} from "@aws-sdk/client-s3";
import {
    MIME,
    versionOf,
    avatarPath,
    AVATAR_EXTS,
    AVATAR_MAX_BYTES,
    encodeAvatarBytes,
    parseAvatarName,
    parseInboxKey,
    avatarStorageKey,
    avatarInboxKey,
    legacyAvatarStorageKey,
    type AvatarContentType,
    type AvatarStore,
    type Ext,
} from "./avatar-store";

const UPLOAD_TTL_SEC = 600;

const EXT_OF: Record<AvatarContentType, Ext> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
};

function rethrowStorage(error: unknown): never {
    if (error instanceof NoSuchBucket) {
        throw new AppError(
            503,
            "INTERNAL_ERROR",
            "Profile photo storage isn't ready. Run `neon deploy` so the assets bucket exists."
        );
    }
    throw error;
}

export interface ObjectStorageConfig {
    bucket: string;
    endpoint: string;
    region: string;
    accessKeyId: string;
    secretAccessKey: string;
}

function keysForUser(userId: string): string[] {
    return AVATAR_EXTS.flatMap((ext) => [
        avatarStorageKey(userId, ext),
        legacyAvatarStorageKey(userId, ext),
    ]);
}

export function createS3AvatarStore(config: ObjectStorageConfig): AvatarStore {
    const s3 = new S3Client({
        endpoint: config.endpoint,
        region: config.region,
        forcePathStyle: true,
        credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
    });
    const removeKeys = (keys: string[]) =>
        keys.length === 0
            ? Promise.resolve()
            : s3.send(
                  new DeleteObjectsCommand({
                      Bucket: config.bucket,
                      Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true },
                  })
              );
    return {
        async beginUpload(userId, contentType) {
            const ext = EXT_OF[contentType];
            const key = avatarInboxKey(userId, randomUUID(), ext);
            try {
                const uploadUrl = await getSignedUrl(
                    s3,
                    new PutObjectCommand({
                        Bucket: config.bucket,
                        Key: key,
                        ContentType: contentType,
                    }),
                    { expiresIn: UPLOAD_TTL_SEC }
                );
                return {
                    uploadUrl,
                    headers: { "Content-Type": contentType },
                    key,
                    maxBytes: AVATAR_MAX_BYTES,
                    expiresIn: UPLOAD_TTL_SEC,
                };
            } catch (error) {
                rethrowStorage(error);
            }
        },
        async completeUpload(userId, key) {
            const inbox = parseInboxKey(userId, key);
            if (!inbox) throw new AppError(400, "VALIDATION_ERROR", "Invalid upload.");
            try {
                const head = await s3.send(
                    new HeadObjectCommand({ Bucket: config.bucket, Key: key })
                );
                const size = head.ContentLength ?? 0;
                if (size <= 0 || size > AVATAR_MAX_BYTES) {
                    throw new AppError(400, "VALIDATION_ERROR", "Keep the photo under 10 MB.");
                }
                const object = await s3.send(
                    new GetObjectCommand({ Bucket: config.bucket, Key: key })
                );
                const raw = await object.Body?.transformToByteArray();
                if (!raw?.length) {
                    throw new AppError(
                        400,
                        "VALIDATION_ERROR",
                        "Upload the photo before finishing."
                    );
                }
                const avatar = await encodeAvatarBytes(userId, Buffer.from(raw));
                const finalKey = avatarStorageKey(userId, avatar.ext);
                await s3.send(
                    new PutObjectCommand({
                        Bucket: config.bucket,
                        Key: finalKey,
                        Body: avatar.bytes,
                        ContentType: MIME[avatar.ext],
                    })
                );
                await removeKeys([...keysForUser(userId).filter((k) => k !== finalKey), key]);
                return avatarPath(avatar);
            } catch (error) {
                if (error instanceof AppError) throw error;
                if (error instanceof NoSuchKey) {
                    throw new AppError(
                        400,
                        "VALIDATION_ERROR",
                        "Upload the photo before finishing."
                    );
                }
                rethrowStorage(error);
            }
        },
        async read(fileName) {
            const name = parseAvatarName(fileName);
            if (!name) return null;
            for (const key of [
                avatarStorageKey(name.userId, name.ext),
                legacyAvatarStorageKey(name.userId, name.ext),
            ]) {
                try {
                    const object = await s3.send(
                        new GetObjectCommand({ Bucket: config.bucket, Key: key })
                    );
                    const bytes = await object.Body?.transformToByteArray();
                    if (!bytes) continue;
                    return {
                        bytes: Buffer.from(bytes),
                        contentType: MIME[name.ext],
                        version: versionOf(bytes),
                    };
                } catch (error) {
                    if (error instanceof NoSuchKey) continue;
                    rethrowStorage(error);
                }
            }
            return null;
        },
        async remove(userId) {
            if (!parseAvatarName(`${userId}.jpg`)) return;
            try {
                await removeKeys(keysForUser(userId));
            } catch (error) {
                rethrowStorage(error);
            }
        },
    };
}
