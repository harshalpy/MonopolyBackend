import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import type { Database } from "@/db/client";
import { withTimeout } from "@/lib/with-timeout";

export interface ProfileRepository {
    setImage: (userId: string, image: string | null) => Promise<void>;
}

export function createProfileRepository(authDb: Database): ProfileRepository {
    return {
        async setImage(userId, image) {
            await withTimeout(
                authDb
                    .update(users)
                    .set({ image, updatedAt: new Date() })
                    .where(eq(users.id, userId)),
                5000,
                "Profile photo write"
            );
        },
    };
}
