import type { BetterAuthOptions } from "better-auth";
import { imageForUpdate, imageForNewAccount } from "./auth-images";
import { validDisplayName, displayNameForNewAccount } from "./display-name";

type DatabaseHooks = NonNullable<BetterAuthOptions["databaseHooks"]>;

interface HookDeps {
    onSessionEnded?: ((userId: string) => void) | undefined;
}

export function authDatabaseHooks({ onSessionEnded }: HookDeps): DatabaseHooks {
    return {
        user: {
            create: {
                before: (user, context) => {
                    const fields = user as {
                        newsletterConsent?: unknown;
                    };
                    return Promise.resolve({
                        data: {
                            ...user,
                            name: displayNameForNewAccount(user.name),
                            image: imageForNewAccount(user.image, context?.path),
                            newsletterConsent: fields.newsletterConsent === true,
                        },
                    });
                },
            },
            update: {
                before(user, context) {
                    const fields = user as {
                        newsletterConsent?: unknown;
                    };
                    const data: Record<string, unknown> = { ...user };
                    if (user.name !== undefined) data.name = validDisplayName(user.name);
                    if (user.image !== undefined) {
                        const userId = context?.context.session?.user.id;
                        data.image = imageForUpdate(user.image, { userId, path: context?.path });
                    }
                    if (fields.newsletterConsent !== undefined) {
                        data.newsletterConsent = fields.newsletterConsent === true;
                    }
                    return Promise.resolve({ data });
                },
            },
        },
        session: {
            delete: {
                after: (session) => {
                    onSessionEnded?.(session.userId);
                    return Promise.resolve();
                },
            },
        },
    };
}
