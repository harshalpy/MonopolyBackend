import sharp from "sharp";
import { NoSuchKey, S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";

void mock.module("@aws-sdk/s3-request-presigner", () => ({
    getSignedUrl: () => Promise.resolve("https://storage.example.test/presigned-put"),
}));

const { createS3AvatarStore } = await import("@/modules/players/avatar-store-s3");

const { avatarInboxKey, avatarStorageKey, legacyAvatarStorageKey } =
    await import("@/modules/players/avatar-store");

const { AppError } = await import("@/lib/errors");

const USER = "11111111-1111-1111-1111-111111111111";

const PNG = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#123456" } })
    .png()
    .toBuffer();

const CONFIG = {
    bucket: "assets",
    endpoint: "https://storage.example.test",
    region: "ap-southeast-1",
    accessKeyId: "key",
    secretAccessKey: "secret",
};

interface SentCommand {
    constructor: {
        name: string;
    };
    input: Record<string, unknown>;
}

function stubS3(reply: (command: SentCommand) => unknown = () => ({})) {
    const sent: SentCommand[] = [];
    const send = spyOn(S3Client.prototype, "send").mockImplementation(((command: SentCommand) => {
        sent.push(command);
        return Promise.resolve(reply(command));
    }) as never);
    return { sent, send };
}

afterEach(() => {
    spyOn(S3Client.prototype, "send").mockRestore();
});
describe("S3 avatar store", () => {
    test("beginUpload returns a presigned PUT URL under {userId}/avatar/inbox/", async () => {
        stubS3();
        const store = createS3AvatarStore(CONFIG);
        const slot = await store.beginUpload(USER, "image/png");
        expect(slot.uploadUrl).toBe("https://storage.example.test/presigned-put");
        expect(slot.headers["Content-Type"]).toBe("image/png");
        expect(slot.key.startsWith(`${USER}/avatar/inbox/`)).toBe(true);
        expect(slot.maxBytes).toBe(10 * 1024 * 1024);
    });
    test("completeUpload re-encodes the inbox object to avatar.webp", async () => {
        const inbox = avatarInboxKey(USER, "22222222-2222-2222-2222-222222222222", "png");
        const { sent } = stubS3((command) => {
            if (command.constructor.name === "HeadObjectCommand") {
                return { ContentLength: PNG.length };
            }
            if (command.constructor.name === "GetObjectCommand") {
                return {
                    Body: { transformToByteArray: () => Promise.resolve(new Uint8Array(PNG)) },
                };
            }
            return {};
        });
        const path = await createS3AvatarStore(CONFIG).completeUpload(USER, inbox);
        expect(path).toMatch(new RegExp(`^/api/v1/avatars/${USER}\\.webp\\?v=[0-9a-f]{10}$`));
        const put = sent.find((c) => c.constructor.name === "PutObjectCommand");
        expect(put?.input).toMatchObject({
            Bucket: "assets",
            Key: avatarStorageKey(USER, "webp"),
            ContentType: "image/webp",
        });
    });
    test("completeUpload rejects a missing inbox object", async () => {
        stubS3(() => {
            throw new NoSuchKey({ message: "missing", $metadata: {} });
        });
        const store = createS3AvatarStore(CONFIG);
        const error = await store
            .completeUpload(
                USER,
                avatarInboxKey(USER, "22222222-2222-2222-2222-222222222222", "png")
            )
            .catch((e: unknown) => e);
        expect(error).toBeInstanceOf(AppError);
    });
    test("reads the new layout, then falls back to legacy avatars/ keys", async () => {
        stubS3((command) => {
            if (command.input.Key === legacyAvatarStorageKey(USER, "png")) {
                return {
                    Body: { transformToByteArray: () => Promise.resolve(new Uint8Array(PNG)) },
                };
            }
            throw new NoSuchKey({ message: "missing", $metadata: {} });
        });
        const store = createS3AvatarStore(CONFIG);
        expect(await store.read(`${USER}.png`)).toMatchObject({
            bytes: PNG,
            contentType: "image/png",
            version: expect.stringMatching(/^[0-9a-f]{10}$/),
        });
        expect(await store.read(`${USER}.jpg`)).toBeNull();
        expect(await store.read("../secrets.png")).toBeNull();
    });
    test("removing deletes published formats on both layouts", async () => {
        const { sent } = stubS3();
        await createS3AvatarStore(CONFIG).remove(USER);
        const deleted = (
            sent[0]?.input as {
                Delete: {
                    Objects: {
                        Key: string;
                    }[];
                };
            }
        ).Delete.Objects;
        expect(deleted.map((o) => o.Key).sort()).toEqual(
            [
                avatarStorageKey(USER, "jpg"),
                avatarStorageKey(USER, "png"),
                avatarStorageKey(USER, "webp"),
                legacyAvatarStorageKey(USER, "jpg"),
                legacyAvatarStorageKey(USER, "png"),
                legacyAvatarStorageKey(USER, "webp"),
            ].sort()
        );
    });
});
