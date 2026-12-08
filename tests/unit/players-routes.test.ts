import sharp from "sharp";
import request from "supertest";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { photoDataUrl } from "./fakes";
import { buildTestApp } from "../helpers";
import { mkdtemp, rm } from "node:fs/promises";
import type { Player } from "@/modules/players/player";
import { afterAll, describe, expect, test } from "bun:test";
import { createLocalAvatarStore } from "../helpers/local-avatar-store";
import { createPlayerService } from "@/modules/players/service/players";

const felix: Player = {
    id: "11111111-1111-1111-1111-111111111111",
    name: "Felix",
    image: null,
    emailVerified: true,
};

const dir = await mkdtemp(join(tmpdir(), "avatars-routes-"));

const PNG = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#abcdef" } })
    .png()
    .toBuffer();

afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
});

function appWith(player: Player | null) {
    const images = new Map<string, string | null>();
    const players = createPlayerService({
        avatars: createLocalAvatarStore(dir),
        profiles: { setImage: (userId, image) => Promise.resolve(void images.set(userId, image)) },
    });
    return {
        images,
        app: buildTestApp({ players: { lookupPlayer: () => Promise.resolve(player), players } }),
    };
}

async function uploadPng(app: ReturnType<typeof appWith>["app"], bytes = PNG) {
    const begin = await request(app)
        .post("/api/v1/me/avatar/upload")
        .send({ contentType: "image/png" })
        .expect(200);
    const { uploadUrl, headers, key } = begin.body as {
        uploadUrl: string;
        headers: Record<string, string>;
        key: string;
    };
    await request(app).put(uploadUrl).set(headers).send(bytes).expect(204);
    return request(app).post("/api/v1/me/avatar/complete").send({ key }).expect(200);
}

describe("/api/v1 avatar routes", () => {
    test("uploading needs a session", async () => {
        const anonymous = await request(appWith(null).app)
            .post("/api/v1/me/avatar/upload")
            .send({ contentType: "image/png" })
            .expect(401);
        expect(anonymous.body.error.code).toBe("UNAUTHORIZED");
    });
    test("an upload sets the profile photo server-side; deleting clears it", async () => {
        const { app, images } = appWith(felix);
        const saved = await uploadPng(app);
        const image = saved.body.image as string;
        expect(image).toMatch(/^\/api\/v1\/avatars\/[0-9a-f-]{36}\.webp\?v=[0-9a-f]{10}$/);
        expect(images.get(felix.id)).toBe(image);
        await request(app).delete("/api/v1/me/avatar").expect(200, { image: null });
        expect(images.get(felix.id)).toBeNull();
        await request(app).get(image).expect(404);
    });
    test("only the current version is cached for good, and other sites may load it", async () => {
        const { app } = appWith(felix);
        const saved = await uploadPng(app);
        const image = saved.body.image as string;
        const served = await request(app).get(image).expect(200);
        expect(served.headers["content-type"]).toBe("image/webp");
        expect(served.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
        expect(served.headers["cross-origin-resource-policy"]).toBe("cross-origin");
        const path = image.split("?")[0] ?? "";
        for (const stale of [`${path}?v=0123456789`, path]) {
            const res = await request(app).get(stale).expect(200);
            expect(res.headers["cache-control"]).toBe("no-cache");
        }
    });
    test("a phone photo is served resized, with its EXIF (GPS, camera) stripped", async () => {
        const { app } = appWith(felix);
        const photo = await photoDataUrl(1200, 900);
        const match = /^data:image\/\w+;base64,(.+)$/.exec(photo);
        const bytes = Buffer.from(match?.[1] ?? "", "base64");
        const begin = await request(app)
            .post("/api/v1/me/avatar/upload")
            .send({ contentType: "image/jpeg" })
            .expect(200);
        await request(app)
            .put(begin.body.uploadUrl as string)
            .set(begin.body.headers as Record<string, string>)
            .send(bytes)
            .expect(204);
        const saved = await request(app)
            .post("/api/v1/me/avatar/complete")
            .send({ key: begin.body.key })
            .expect(200);
        const served = await request(app)
            .get(saved.body.image as string)
            .buffer(true)
            .parse((res, done) => {
                const chunks: Buffer[] = [];
                res.on("data", (chunk: Buffer) => chunks.push(chunk));
                res.on("end", () => {
                    done(null, Buffer.concat(chunks));
                });
            })
            .expect(200);
        const body = served.body as Buffer;
        const meta = await sharp(body).metadata();
        expect([meta.format, meta.width, meta.height, meta.exif]).toEqual([
            "webp",
            512,
            384,
            undefined,
        ]);
        expect(body.toString("latin1")).not.toContain("GPS 51.5N");
    });
});
