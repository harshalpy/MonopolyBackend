import { AppError } from "@/lib/errors";
import { fromNodeHeaders } from "better-auth/node";
import type { IncomingHttpHeaders } from "node:http";

export interface Player {
    id: string;
    name: string;
    image: string | null;
    emailVerified: boolean;
}

export type PlayerLookup = (headers: IncomingHttpHeaders) => Promise<Player | null>;

interface SessionReader {
    api: {
        getSession: (input: { headers: Headers }) => Promise<{
            user: {
                id: string;
                name: string;
                image?: string | null | undefined;
                emailVerified?: boolean | undefined;
            };
        } | null>;
    };
}

export function sessionPlayerLookup(auth: SessionReader): PlayerLookup {
    return async (headers) => {
        const session = await auth.api.getSession({ headers: fromNodeHeaders(headers) });
        if (!session) return null;
        const { id, name, image, emailVerified } = session.user;
        return { id, name, image: image ?? null, emailVerified: emailVerified === true };
    };
}

export function requireVerifiedEmail(player: Pick<Player, "emailVerified">): void {
    if (!player.emailVerified)
        throw new AppError(
            403,
            "EMAIL_NOT_VERIFIED",
            "Confirm your email first; we sent you a link when you signed up"
        );
}
