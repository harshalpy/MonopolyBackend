import request from "supertest";
import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { buildTestApp, baseEnvVars } from "../helpers";
import type { Player } from "@/modules/players/player";
import { createConfigService } from "@/modules/config/service/config";
import { createBootstrapService } from "@/modules/me/service/bootstrap";
import type { BootstrapRepository } from "@/modules/me/repository/bootstrap";

const felix: Player = { id: "u1", name: "Felix", image: null, emailVerified: true };

const logger = createLogger(loadEnv({ ...baseEnvVars }));

function bootstrapApp(player: Player | null) {
    const repository: BootstrapRepository = {
        load: () =>
            Promise.resolve({
                coins: 400,
                shields: 2,
                comebackClaimed: false,
                matches: 1,
                claimed: new Set<string>(),
            }),
    };
    return buildTestApp({
        bootstrap: {
            lookupPlayer: () => Promise.resolve(player),
            bootstrap: createBootstrapService({
                repository,
                config: createConfigService({ repository: configRows(), logger }),
                now: () => Date.parse("2026-10-21T12:00:00Z"),
            }),
        },
    });
}

describe("GET /me/bootstrap", () => {
    test("returns wallet and daily rewards in one response", async () => {
        await request(bootstrapApp(null)).get("/api/v1/me/bootstrap").expect(401);
        const res = await request(bootstrapApp(felix)).get("/api/v1/me/bootstrap").expect(200);
        expect(res.headers["cache-control"]).toBe("no-store");
        expect(res.body.wallet).toMatchObject({
            coins: 400,
            shields: 2,
            comeback: { available: false, coins: 200, below: 100 },
        });
        expect(res.body.rewards).toMatchObject({
            day: "2026-10-21",
            login: { coins: 200, claimed: false },
            matches: { played: 1 },
            ready: 1,
        });
    });
});
