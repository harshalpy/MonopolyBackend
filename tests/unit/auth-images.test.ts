import { describe, expect, test } from "bun:test";
import { imageForUpdate, imageForNewAccount } from "@/modules/auth/auth-images";

const ME = "11111111-1111-4111-8111-111111111111";

const GOOGLE_PHOTO = "https://lh3.googleusercontent.com/a/ACg8ocK-photo=s96-c";

describe("profile photo sources", () => {
    test("a new account keeps only a Google photo, and only from a Google sign-in", () => {
        expect(imageForNewAccount(GOOGLE_PHOTO, "/callback/:id")).toBe(GOOGLE_PHOTO);
        expect(imageForNewAccount(GOOGLE_PHOTO, "/sign-in/social")).toBe(GOOGLE_PHOTO);
        expect(imageForNewAccount(GOOGLE_PHOTO, "/sign-up/email")).toBeNull();
        expect(imageForNewAccount(GOOGLE_PHOTO, undefined)).toBeNull();
        for (const hostile of [
            "http://lh3.googleusercontent.com/a/x",
            "https://lh3.googleusercontent.com.evil.example/a/x",
            "https://lh3.googleusercontent.com:8443/a/x",
            "https://evil.example/a.png",
            42,
        ])
            expect(imageForNewAccount(hostile, "/callback/:id")).toBeNull();
    });
    test("an update may clear the photo or use the player's own versioned upload", () => {
        const me = { userId: ME, path: "/update-user" };
        expect(imageForUpdate(null, me)).toBeNull();
        for (const ext of ["jpg", "png", "webp"]) {
            const own = `/api/v1/avatars/${ME}.${ext}?v=0123456789`;
            expect(imageForUpdate(own, me)).toBe(own);
        }
        expect(imageForUpdate(GOOGLE_PHOTO, { userId: ME, path: "/callback/:id" })).toBe(
            GOOGLE_PHOTO
        );
    });
    test("anything else is refused with INVALID_IMAGE", () => {
        const me = { userId: ME, path: "/update-user" };
        for (const hostile of [
            GOOGLE_PHOTO,
            `/api/v1/avatars/${ME}.webp?v=0123456789x`,
            `/api/v1/avatars/${ME}.webp?v=XYZ3456789`,
            `/api/v1/avatars/${ME}.webp`,
            `https://api.example/api/v1/avatars/${ME}.webp?v=0123456789`,
            "",
        ])
            expect(() => imageForUpdate(hostile, me)).toThrow();
        const noSession = { userId: undefined, path: "/update-user" };
        expect(() => imageForUpdate(`/api/v1/avatars/${ME}.webp?v=0123456789`, noSession)).toThrow(
            "POST /api/v1/me/avatar"
        );
    });
});
