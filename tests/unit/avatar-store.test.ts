import sharp from "sharp";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "@/lib/errors";
import { access, mkdtemp, rm } from "node:fs/promises";
import { afterEach, describe, expect, test } from "bun:test";
import { createLocalAvatarStore } from "../helpers/local-avatar-store";
import { AVATAR_MAX_BYTES, avatarStorageKey } from "@/modules/players/avatar-store";

const USER = "11111111-1111-1111-1111-111111111111";

const dirs: string[] = [];

afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function store() {
    const dir = await mkdtemp(join(tmpdir(), "avatars-"));
    dirs.push(dir);
    return createLocalAvatarStore(dir);
}

const solid = (width: number, height: number, background: string) =>
    sharp({ create: { width, height, channels: 3, background } });

async function upload(avatars: ReturnType<typeof createLocalAvatarStore>, bytes: Buffer) {
    const slot = await avatars.beginUpload(USER, "image/png");
    await avatars.putUpload?.(USER, slot.key, bytes, "image/png");
    return avatars.completeUpload(USER, slot.key);
}

describe("avatar store", () => {
    test("re-encodes uploads to WebP at most 512 px under {userId}/avatar/", async () => {
        const dir = await mkdtemp(join(tmpdir(), "avatars-"));
        dirs.push(dir);
        const avatars = createLocalAvatarStore(dir);
        const png = await solid(900, 600, "#ff0000").png().toBuffer();
        const path = await upload(avatars, png);
        expect(path).toMatch(new RegExp(`^/api/v1/avatars/${USER}\\.webp\\?v=[0-9a-f]{10}$`));
        await access(join(dir, ...avatarStorageKey(USER, "webp").split("/")));
        const file = await avatars.read(`${USER}.webp`);
        expect(file?.contentType).toBe("image/webp");
        expect(path.endsWith(`?v=${file?.version ?? ""}`)).toBe(true);
        const meta = await sharp(file?.bytes).metadata();
        expect([meta.format, meta.width, meta.height]).toEqual(["webp", 512, 341]);
    });
    test("strips EXIF metadata such as GPS and camera details", async () => {
        const avatars = await store();
        const jpeg = await solid(64, 64, "#00ff00")
            .withExif({ IFD0: { Copyright: "home-gps-48.85,2.35" } })
            .jpeg()
            .toBuffer();
        expect((await sharp(jpeg).metadata()).exif).toBeDefined();
        const slot = await avatars.beginUpload(USER, "image/jpeg");
        await avatars.putUpload?.(USER, slot.key, jpeg, "image/jpeg");
        await avatars.completeUpload(USER, slot.key);
        const file = await avatars.read(`${USER}.webp`);
        const meta = await sharp(file?.bytes).metadata();
        expect(meta.exif).toBeUndefined();
        expect(file?.bytes.toString("latin1")).not.toContain("home-gps");
    });
    test("a different photo gets a new version under the same name", async () => {
        const avatars = await store();
        const red = await solid(8, 8, "#ff0000").png().toBuffer();
        const blue = await solid(8, 8, "#0000ff").png().toBuffer();
        const first = await upload(avatars, red);
        const second = await upload(avatars, blue);
        expect(first.split("?")[0]).toBe(second.split("?")[0]);
        expect(first).not.toBe(second);
    });
    test("rejects oversize uploads and corrupt images", async () => {
        const avatars = await store();
        const slot = await avatars.beginUpload(USER, "image/png");
        const oversize = Buffer.alloc(AVATAR_MAX_BYTES + 1, 0x89);
        const putError = await avatars
            .putUpload?.(USER, slot.key, oversize, "image/png")
            .catch((e: unknown) => e);
        expect(putError).toBeInstanceOf(AppError);
        const corrupt = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
        const okSlot = await avatars.beginUpload(USER, "image/jpeg");
        await avatars.putUpload?.(USER, okSlot.key, corrupt, "image/jpeg");
        const completeError = await avatars
            .completeUpload(USER, okSlot.key)
            .catch((e: unknown) => e);
        expect(completeError).toBeInstanceOf(AppError);
    });
});
