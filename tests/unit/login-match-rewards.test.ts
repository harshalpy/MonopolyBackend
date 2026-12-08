import { DAY_MS } from "@/lib/time";
import { configRows } from "./fakes";
import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { createConfigService } from "@/modules/config/service/config";
import { createRewardsService } from "@/modules/rewards/service/rewards";
import type { RewardsRepository } from "@/modules/rewards/repository/rewards";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

const NOON = Date.parse("2026-10-21T12:00:00Z");

const felix = { id: "u1", emailVerified: true };

function setup(played: number) {
    const paid: {
        coins: number;
        reason: string;
        ref: string;
    }[] = [];
    const state = { played, now: NOON };
    const matchesBetween = (_user: string, from: Date, to: Date) =>
        Promise.resolve(from.getTime() <= state.now && state.now < to.getTime() ? state.played : 0);
    const claimed = (_user: string, day: string) =>
        Promise.resolve(new Set(paid.filter((p) => p.ref.startsWith(day)).map((p) => p.ref)));
    const repository: RewardsRepository = {
        matchesBetween,
        claimed,
        daySnapshot: async (user, day, from, to) => ({
            matches: await matchesBetween(user, from, to),
            claimed: await claimed(user, day),
        }),
    };
    const service = createRewardsService({
        repository,
        wallet: {
            credit: (_user, coins, reason, ref) => {
                if (!paid.some((p) => p.reason === reason && p.ref === ref))
                    paid.push({ coins, reason, ref });
                return Promise.resolve();
            },
        },
        config: createConfigService({ repository: configRows({}), logger }),
        now: () => state.now,
    });
    return { service, paid, state };
}

const errorOf = (promise: Promise<unknown>) =>
    promise.then(
        () => null,
        (e: unknown) => e
    );

describe("daily login and match rewards", () => {
    test("pays the login bonus once a day", async () => {
        const { service, paid } = setup(0);
        const before = await service.status("u1");
        expect(before.login).toEqual({ coins: 200, claimed: false });
        expect(before.ready).toBe(1);
        expect((await service.claim(felix, { kind: "login" })).coins).toBe(200);
        expect(await errorOf(service.claim(felix, { kind: "login" }))).toMatchObject({
            code: "CONFLICT",
        });
        expect(paid).toEqual([{ coins: 200, reason: "daily.login", ref: "2026-10-21" }]);
    });
    test("unlocks the 3, 5, 7 and 10 match milestones as matches are finished", async () => {
        const { service, paid, state } = setup(5);
        const status = await service.status("u1");
        expect(status.matches.milestones.map((m) => [m.matches, m.coins, m.ready])).toEqual([
            [3, 1000, true],
            [5, 3000, true],
            [7, 5000, false],
            [10, 10000, false],
        ]);
        await service.claim(felix, { kind: "matches", matches: 3 });
        await service.claim(felix, { kind: "matches", matches: 5 });
        expect(await errorOf(service.claim(felix, { kind: "matches", matches: 7 }))).toMatchObject({
            code: "CONFLICT",
        });
        state.played = 10;
        await service.claim(felix, { kind: "matches", matches: 10 });
        expect(paid.map((p) => p.ref)).toEqual(["2026-10-21:3", "2026-10-21:5", "2026-10-21:10"]);
    });
    test("an unverified email can see its rewards but not collect them", async () => {
        const { service, paid } = setup(3);
        const unverified = { id: "u1", emailVerified: false };
        expect((await service.status("u1")).ready).toBe(2);
        for (const request of [{ kind: "login" }, { kind: "matches", matches: 3 }] as const)
            expect(await errorOf(service.claim(unverified, request))).toMatchObject({
                status: 403,
                code: "EMAIL_NOT_VERIFIED",
            });
        expect(paid).toEqual([]);
    });
    test("starts fresh the next UTC day", async () => {
        const { service, state } = setup(3);
        await service.claim(felix, { kind: "login" });
        await service.claim(felix, { kind: "matches", matches: 3 });
        state.now = NOON + DAY_MS;
        state.played = 0;
        const next = await service.status("u1");
        expect(next.day).toBe("2026-10-22");
        expect(next.login.claimed).toBe(false);
        expect(next.matches.milestones.every((m) => !m.claimed && !m.ready)).toBe(true);
    });
});
