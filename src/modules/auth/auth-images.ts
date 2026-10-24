import { APIError } from "better-auth/api";

const GOOGLE_PHOTO_HOST = "lh3.googleusercontent.com";

const AVATAR_SUFFIX = /^(jpg|png|webp)\?v=[0-9a-f]{10}$/;

function isGoogleFlow(path: string | undefined): boolean {
    if (!path) return false;
    return path.startsWith("/callback/") || path === "/sign-in/social" || path === "/link-social";
}

function isOwnAvatar(image: string, userId: string): boolean {
    const prefix = `/api/v1/avatars/${userId}.`;
    return image.startsWith(prefix) && AVATAR_SUFFIX.test(image.slice(prefix.length));
}

function isGooglePhoto(image: string): boolean {
    const url = URL.parse(image);
    return url?.protocol === "https:" && url.hostname === GOOGLE_PHOTO_HOST && url.port === "";
}

export function imageForNewAccount(image: unknown, path: string | undefined): string | null {
    if (typeof image !== "string") return null;
    return isGoogleFlow(path) && isGooglePhoto(image) ? image : null;
}

export function imageForUpdate(
    image: unknown,
    who: {
        userId: string | undefined;
        path: string | undefined;
    }
): string | null {
    if (image === null) return null;
    if (typeof image === "string") {
        if (who.userId && isOwnAvatar(image, who.userId)) return image;
        if (isGoogleFlow(who.path) && isGooglePhoto(image)) return image;
    }
    throw new APIError("BAD_REQUEST", {
        code: "INVALID_IMAGE",
        message: "Upload a profile photo with POST /api/v1/me/avatar/upload instead.",
    });
}
