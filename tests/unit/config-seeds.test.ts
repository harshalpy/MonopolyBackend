import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { CONFIG_REGISTRY } from "@/modules/config/config.registry";

const MIGRATIONS = join(import.meta.dir, "../../src/db/migrations");

function seededKeys(): Set<string> {
    const keys = new Set<string>();
    for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql"))) {
        const sql = readFileSync(join(MIGRATIONS, file), "utf8");
        for (const match of sql.matchAll(/^\('([A-Za-z.]+)', 'global'/gm))
            if (match[1]) keys.add(match[1]);
    }
    return keys;
}

describe("platform_config seeds", () => {
    test("every registry key has a global row seeded by a migration", () => {
        const seeded = seededKeys();
        const missing = Object.keys(CONFIG_REGISTRY).filter((key) => !seeded.has(key));
        expect(missing).toEqual([]);
    });
});
