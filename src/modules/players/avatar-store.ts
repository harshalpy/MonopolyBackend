import sharp from "sharp";
import { AppError } from "@/lib/errors";
import { createHash } from "node:crypto";

export const AVATAR_MAX_BYTES = 10 * 1024 * 1024;

const MAX_SIDE = 512;

const MAX_INPUT_PIXELS = 25000000;

const USER_ID = /^[0-9a-f-]{36}$/i;

export type Ext = "jpg" | "png" | "webp";

export type AvatarContentType = "image/jpeg" | "image/png" | "image/webp";

export const MIME: Record<Ext, string> = {
    jpg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
};

interface StoredAvatar {
    bytes: Buffer;
    contentType: string;
    version: string;
}

interface AvatarUploadSlot {
    uploadUrl: string;
    headers: Record<string, string>;
    key: string;
    maxBytes: number;
    expiresIn: number;
}

export interface AvatarStore {
    beginUpload: (userId: string, contentType: AvatarContentType) => Promise<AvatarUploadSlot>;
    putUpload?: (
        userId: string,
        key: string,
        bytes: Buffer,
        contentType: AvatarContentType
    ) => Promise<void>;
    completeUpload: (userId: string, key: string) => Promise<string>;
    read: (fileName: string) => Promise<StoredAvatar | null>;
    remove: (userId: string) => Promise<void>;
}

export interface DecodedAvatar {
    fileName: string;
    ext: Ext;
    bytes: Buffer;
    version: string;
}

export const versionOf = (bytes: Uint8Array) =>
    createHash("sha256").update(bytes).digest("hex").slice(0, 10);

export function parseContentType(value: string): AvatarContentType | null {
    const normalized = value.trim().toLowerCase();
    if (normalized === "image/jpeg" || normalized === "image/jpg") return "image/jpeg";
    if (normalized === "image/png") return "image/png";
    if (normalized === "image/webp") return "image/webp";
    return null;
}

export async function encodeAvatarBytes(userId: string, bytes: Buffer): Promise<DecodedAvatar> {
    if (!USER_ID.test(userId)) throw new AppError(400, "VALIDATION_ERROR", "Invalid player.");
    if (bytes.length === 0 || bytes.length > AVATAR_MAX_BYTES) {
        throw new AppError(400, "VALIDATION_ERROR", "Keep the photo under 10 MB.");
    }
    const encoded = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize(MAX_SIDE, MAX_SIDE, { fit: "inside", withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer()
        .catch(() => {
            throw new AppError(400, "VALIDATION_ERROR", "That file doesn't look like an image.");
        });
    return {
        fileName: `${userId}.webp`,
        ext: "webp",
        bytes: encoded,
        version: versionOf(encoded),
    };
}

export function parseAvatarName(fileName: string): {
    userId: string;
    ext: Ext;
} | null {
    const parsed = /^([0-9a-f-]{36})\.(jpg|png|webp)$/i.exec(fileName);
    const userId = parsed?.[1];
    const ext = parsed?.[2]?.toLowerCase();
    if (!userId || (ext !== "jpg" && ext !== "png" && ext !== "webp")) return null;
    return { userId, ext };
}

export const avatarPath = ({ fileName, version }: DecodedAvatar) =>
    `/api/v1/avatars/${fileName}?v=${version}`;

export const AVATAR_EXTS = Object.keys(MIME) as Ext[];

function userAssetKey(userId: string, kind: string, fileName: string): string {
    return `${userId}/${kind}/${fileName}`;
}

export function avatarStorageKey(userId: string, ext: Ext): string {
    return userAssetKey(userId, "avatar", `avatar.${ext}`);
}

export function avatarInboxKey(userId: string, uploadId: string, ext: Ext): string {
    return userAssetKey(userId, "avatar", `inbox/${uploadId}.${ext}`);
}

export function legacyAvatarStorageKey(userId: string, ext: Ext): string {
    return `avatars/${userId}.${ext}`;
}

export function parseInboxKey(
    userId: string,
    key: string
): {
    uploadId: string;
    ext: Ext;
} | null {
    const prefix = `${userId}/avatar/inbox/`;
    if (!key.startsWith(prefix)) return null;
    const rest = key.slice(prefix.length);
    const parsed = /^([0-9a-f-]{36})\.(jpg|png|webp)$/i.exec(rest);
    const uploadId = parsed?.[1];
    const ext = parsed?.[2]?.toLowerCase();
    if (!uploadId || (ext !== "jpg" && ext !== "png" && ext !== "webp")) return null;
    return { uploadId, ext };
}
