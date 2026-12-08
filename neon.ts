import { defineConfig } from "@neon/config/v1";

export default defineConfig({
    auth: false,
    buckets: {
        /** Private: profile photo inbox + encoded avatars (served via API or signed URLs). */
        assets: { access: "private" },
        /** Public: static game art (cards, bots, illustrations, brand, coins). */
        empiredeal: { access: "public_read" },
    },
    branch: (branch) => {
        if (branch.isDefault || branch.exists) return {};
        return { ttl: "7d" };
    },
});
