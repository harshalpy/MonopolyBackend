import { inArray } from "drizzle-orm";
import { loadEnv } from "@/config/env";
import { testDatabases } from "../helpers";
import type { Database } from "@/db/client";
import { createLogger } from "@/lib/logger";
import { sql, type SQL } from "drizzle-orm";
import { users, matches, platformConfig } from "@/db/schema";
import type { MatchRecord } from "@/modules/game/game.types";
import { PrivilegedRoleError, guardDatabaseRoles } from "@/db/guard";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { withUser, withAdmin, withSystem, type Tx } from "@/db/context";
import { createWalletRepository } from "@/modules/wallet/repository/wallet";
import { createDailyRepository } from "@/modules/puzzles/repository/puzzles";
import { createMatchHistoryRepository } from "@/modules/game/repository/game";

const env = loadEnv({ ...process.env, LOG_LEVEL: "silent" });

const databases = testDatabases(env);

const backend = databases.app.db;

const auth = databases.auth.db;

const owner = databases.owner.db;

const [alice, bob] = [crypto.randomUUID(), crypto.randomUUID()];

const [bobMatch, aliceMatch, savedMatch] = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
];

const day = "2097-03-04";

const configKey = `it.rls.${crypto.randomUUID()}`;

const GAME_TABLES = [
    "currency_ledger",
    "xp_ledger",
    "player_progress",
    "player_achievements",
    "player_counters",
    "player_missions",
    "player_likes",
    "daily_results",
    "coin_table_ratings",
    "matches",
    "match_players",
    "match_events",
    "platform_config",
] as const;

const insertInto = (table: (typeof GAME_TABLES)[number], userId: string): SQL => {
    const match = crypto.randomUUID();
    const rows: Record<(typeof GAME_TABLES)[number], SQL> = {
        currency_ledger: sql`insert into currency_ledger (user_id, delta, reason, reference_id) values (${userId}, 1000, 'it.rls', ${match})`,
        xp_ledger: sql`insert into xp_ledger (user_id, delta, reason, reference_id) values (${userId}, 10, 'it.rls', ${match})`,
        player_progress: sql`insert into player_progress (user_id, pinned) values (${userId}, '[]')`,
        player_achievements: sql`insert into player_achievements (user_id, achievement_id, tier) values (${userId}, 'it', 1)`,
        player_counters: sql`insert into player_counters (user_id, key, value) values (${userId}, 'it', 1)`,
        player_missions: sql`insert into player_missions (user_id, period, slot, mission_id, target, coins) values (${userId}, ${day}, 9, 'it', 1, 1)`,
        player_likes: sql`insert into player_likes (from_user_id, to_user_id, day) values (${userId}, ${bob}, ${day})`,
        daily_results: sql`insert into daily_results (user_id, day, attempts) values (${userId}, '2097-01-01', 1)`,
        coin_table_ratings: sql`insert into coin_table_ratings (user_id, match_id, rating) values (${userId}, ${match}, 1200)`,
        matches: sql`insert into matches (id, room_code, reason, winner_seats, settings, turns, started_at, ended_at) values (${match}, 'ITRLS', 'goal', '[0]', '{}', 1, now(), now())`,
        match_players: sql`insert into match_players (match_id, seat, user_id, display_name, is_bot, won, net_worth, complete_sets, bank, ended_at) values (${aliceMatch}, 7, ${userId}, 'P', false, false, 0, 0, 0, now())`,
        match_events: sql`insert into match_events (match_id, seq, type, payload, at) values (${aliceMatch}, 99, 'it', '{}', now())`,
        platform_config: sql`insert into platform_config (key, value, description) values (${configKey}, '1', 'it')`,
    };
    return rows[table];
};

async function refusal(run: Promise<unknown>): Promise<string | null> {
    try {
        await run;
        return null;
    } catch (error: unknown) {
        const cause = (
            error as {
                cause?: unknown;
            }
        ).cause;
        return cause instanceof Error ? cause.message : String(error);
    }
}

const REFUSED = /permission denied|row-level security/;

const asUser = (userId: string, query: SQL) => withUser(backend, userId, (tx) => tx.execute(query));

const asSystem = (query: SQL) => withSystem(backend, "it.rls", (tx) => tx.execute(query));

const asAdmin = (query: SQL) => withAdmin(backend, "it", (tx) => tx.execute(query));

const countIn = async (tx: Tx | Database, table: string, where: SQL = sql`true`) => {
    const { rows } = await tx.execute<{
        n: number;
    }>(sql`select count(*)::int as n from ${sql.identifier(table)} where ${where}`);
    return rows[0]?.n ?? -1;
};

function seat(matchId: string, userId: string) {
    return sql`insert into match_players (match_id, seat, user_id, display_name, is_bot, won, net_worth, complete_sets, bank, ended_at)
        values (${matchId}, 0, ${userId}, 'P', false, true, 10, 1, 2, now())`;
}

beforeAll(async () => {
    await owner
        .insert(users)
        .values([alice, bob].map((id) => ({ id, name: "RLS", email: `${id}@test.local` })));
    for (const userId of [alice, bob]) {
        await owner.execute(
            sql`insert into currency_ledger (user_id, delta, reason, reference_id) values (${userId}, 5000, 'it.seed', ${userId})`
        );
        await owner.execute(
            sql`insert into xp_ledger (user_id, delta, reason, reference_id) values (${userId}, 50, 'it.seed', ${userId})`
        );
        await owner.execute(sql`insert into player_progress (user_id, xp) values (${userId}, 50)`);
        await owner.execute(
            sql`insert into player_counters (user_id, key, value) values (${userId}, 'matches', 1)`
        );
        await owner.execute(
            sql`insert into player_achievements (user_id, achievement_id, tier) values (${userId}, 'it', 1)`
        );
        await owner.execute(
            sql`insert into player_missions (user_id, period, slot, mission_id, target, coins) values (${userId}, ${day}, 0, 'it', 1, 100)`
        );
        await owner.execute(
            sql`insert into daily_results (user_id, day, attempts) values (${userId}, ${day}, 1)`
        );
        await owner.execute(
            sql`insert into coin_table_ratings (user_id, match_id, rating) values (${userId}, 'it.seed', 1200)`
        );
    }
    await owner.execute(
        sql`insert into player_likes (from_user_id, to_user_id, day) values (${bob}, ${alice}, ${day})`
    );
    for (const [matchId, userId] of [
        [bobMatch, bob],
        [aliceMatch, alice],
    ] as const) {
        await owner.execute(sql`insert into matches (id, room_code, reason, winner_seats, settings, turns, started_at, ended_at)
            values (${matchId}, 'ITRLS', 'goal', '[0]', '{}', 3, now(), now())`);
        await owner.execute(seat(matchId, userId));
        await owner.execute(
            sql`insert into match_events (match_id, seq, type, payload, at) values (${matchId}, 0, 'turn.ended', '{}', now())`
        );
    }
});
afterAll(async () => {
    await owner.delete(matches).where(inArray(matches.id, [bobMatch, aliceMatch, savedMatch]));
    await owner.delete(users).where(inArray(users.id, [alice, bob]));
    await owner.delete(platformConfig).where(inArray(platformConfig.key, [configKey]));
    await databases.close();
});
describe("row-level security (runs as the real roles)", () => {
    test("1. database_backend without a context reads no rows and every insert fails", async () => {
        for (const table of GAME_TABLES) {
            expect(await countIn(owner, table)).toBeGreaterThan(0);
            expect(await countIn(backend, table)).toBe(0);
            expect(await refusal(backend.execute(insertInto(table, alice)))).toMatch(REFUSED);
        }
        expect((await backend.execute(sql`select id from users`)).rows).toEqual([]);
    });
    test("2. a player can't read another player's rows or a match they didn't play", async () => {
        await withUser(backend, alice, async (tx) => {
            const theirs = sql`user_id = ${bob}`;
            for (const table of [
                "currency_ledger",
                "xp_ledger",
                "player_counters",
                "player_missions",
                "daily_results",
                "coin_table_ratings",
            ])
                expect(await countIn(tx, table, theirs)).toBe(0);
            expect(await countIn(tx, "currency_ledger", sql`user_id = ${alice}`)).toBe(1);
            expect(await countIn(tx, "matches", sql`id = ${bobMatch}`)).toBe(0);
            expect(await countIn(tx, "match_players", sql`match_id = ${bobMatch}`)).toBe(0);
            expect(await countIn(tx, "match_events", sql`match_id = ${bobMatch}`)).toBe(0);
            expect(await countIn(tx, "match_events", sql`match_id = ${aliceMatch}`)).toBe(1);
        });
    });
    test("3. a player can't mint Coins or XP, solve the Daily, like themselves, or set XP", async () => {
        expect(await refusal(asUser(alice, insertInto("currency_ledger", alice)))).toMatch(
            /permission denied/
        );
        expect(await refusal(asUser(alice, insertInto("xp_ledger", alice)))).toMatch(
            /permission denied/
        );
        expect(
            await refusal(
                asUser(
                    alice,
                    sql`insert into daily_results (user_id, day, attempts, solved) values (${alice}, '2097-02-02', 1, true)`
                )
            )
        ).toMatch(/permission denied/);
        expect(
            await refusal(
                asUser(alice, sql`update daily_results set solved = true where user_id = ${alice}`)
            )
        ).toMatch(/permission denied/);
        expect(
            await refusal(
                asUser(
                    alice,
                    sql`insert into player_likes (from_user_id, to_user_id, day) values (${alice}, ${alice}, ${day})`
                )
            )
        ).toMatch(/row-level security/);
        expect(
            await refusal(
                asUser(
                    alice,
                    sql`insert into player_likes (from_user_id, to_user_id, day) values (${bob}, ${alice}, ${day})`
                )
            )
        ).toMatch(/row-level security/);
        expect(
            await refusal(
                asUser(alice, sql`update player_progress set xp = 1000000 where user_id = ${alice}`)
            )
        ).toMatch(/permission denied/);
    });
    test("4. no role can update or delete a ledger row", async () => {
        const runners = {
            system: asSystem,
            user: (q: SQL) => asUser(alice, q),
            admin: asAdmin,
            authentication: (q: SQL) => auth.execute(q),
        };
        for (const [name, run] of Object.entries(runners))
            for (const ledger of ["currency_ledger", "xp_ledger"]) {
                const table = sql.identifier(ledger);
                const update = await refusal(
                    run(sql`update ${table} set delta = delta + 1 where user_id = ${alice}`)
                );
                const remove = await refusal(
                    run(sql`delete from ${table} where user_id = ${alice}`)
                );
                expect({ name, ledger, update, remove }).toMatchObject({
                    update: expect.stringMatching(/permission denied/),
                    remove: expect.stringMatching(/permission denied/),
                });
            }
    });
    test("5. the game roles can't read emails, accounts, sessions, or verifications", async () => {
        const secrets = [
            sql`select email from users`,
            sql`select id from accounts`,
            sql`select id from sessions`,
            sql`select id from verifications`,
        ];
        for (const query of secrets) {
            expect(await refusal(asSystem(query))).toMatch(/permission denied/);
            expect(await refusal(asUser(alice, query))).toMatch(/permission denied/);
            expect(await refusal(backend.execute(query))).toMatch(/permission denied/);
        }
    });
    test("6. database_authentication can't touch any game table", async () => {
        for (const table of GAME_TABLES)
            expect(await refusal(countIn(auth, table))).toMatch(/permission denied/);
        expect(await countIn(auth, "users", sql`id = ${alice}`)).toBe(1);
    });
    test("7. withSystem saves a finished match, pays a payout, and reads the Daily board", async () => {
        const record = {
            matchId: savedMatch,
            roomCode: "ITRLS",
            settings: {},
            startedAt: Date.now() - 60000,
            seats: [alice, bob].map((playerId, seat) => ({
                seat,
                playerId,
                name: "P",
                isBot: false,
                away: false,
            })),
            state: {
                turn: { number: 4 },
                result: {
                    reason: "goal",
                    winnerSeats: [0],
                    standings: [{ seat: 0, netWorth: 9, completeSets: 2, bank: 1 }],
                },
            },
        } as unknown as MatchRecord;
        await createMatchHistoryRepository(backend).saveFinished(record, [], Date.now());
        expect(await countIn(owner, "match_players", sql`match_id = ${savedMatch}`)).toBe(2);
        const wallet = createWalletRepository(backend);
        const win = { userId: alice, coins: 700, reason: "coinTable.win" };
        await wallet.payout(savedMatch, { credits: [win], shieldRefunds: [] });
        expect((await wallet.balance(alice)).coins).toBe(5700);
        const daily = createDailyRepository(backend);
        const reward = { base: 1, speed: 0, streak: 0, shield: false, streakDay: 1, coins: 1 };
        expect(
            await daily.recordSolve(alice, day, { attempt: 1, ms: 1000, line: [], reward })
        ).toBe(true);
        const board = await daily.leaderboard(day, 50);
        expect(board.find((row) => row.userId === alice)).toMatchObject({
            name: "RLS",
            attempts: 1,
        });
        expect(await daily.startAttempt(alice, day, 9)).toBeNull();
        expect(await daily.startAttempt(bob, day, 9)).toBe(2);
    });
    test("8. withAdmin edits platform_config, and its Coin grants must be admin.*", async () => {
        await asAdmin(insertInto("platform_config", alice));
        await asAdmin(
            sql`update platform_config set value = '2', version = version + 1 where key = ${configKey}`
        );
        const [row] = await owner
            .select()
            .from(platformConfig)
            .where(inArray(platformConfig.key, [configKey]));
        expect(row).toMatchObject({ value: 2, version: 2 });
        expect(
            await refusal(
                asAdmin(
                    sql`insert into currency_ledger (user_id, delta, reason, reference_id) values (${alice}, 1, 'coinTable.win', 'it')`
                )
            )
        ).toMatch(/row-level security/);
        await asAdmin(
            sql`insert into currency_ledger (user_id, delta, reason, reference_id) values (${alice}, 1, 'admin.refund', 'it')`
        );
    });
    test("9. the startup guard refuses the owner in production and only warns in development", async () => {
        const logger = createLogger(env);
        const ownerPool = [{ name: "game", db: owner }];
        const error = await guardDatabaseRoles(ownerPool, { production: true, logger }).catch(
            (e: unknown) => e
        );
        expect(error).toBeInstanceOf(PrivilegedRoleError);
        expect(String(error)).toContain("database_owner");
        const runtime = [
            { name: "game", db: backend },
            { name: "auth", db: auth },
        ];
        for (const [pools, production] of [
            [ownerPool, false],
            [runtime, true],
        ] as const) {
            const outcome = await guardDatabaseRoles(pools, { production, logger }).then(
                () => "started",
                (e: unknown) => e
            );
            expect(outcome).toBe("started");
        }
    });
});
