import request from "supertest";
import { buildTestApp } from "../helpers";
import { coinSetup } from "./coin-tables.fakes";
import { describe, expect, test } from "bun:test";
import type { Player } from "@/modules/players/player";
import type { Room } from "@/modules/rooms/rooms.types";
import type { MatchRecord } from "@/modules/game/game.types";
import { splitPot, payoutSeats } from "@/modules/coin-tables/service/coin-tables";

const player = (n: number): Player => ({
    id: `u${n}`,
    name: `P${n}`,
    image: null,
    emailVerified: true,
});

const [felix, rosa, kai, ana, ben, cy] = [0, 1, 2, 3, 4, 5].map(player) as [
    Player,
    Player,
    Player,
    Player,
    Player,
    Player,
];

const rich = Object.fromEntries([0, 1, 2, 3, 4, 5].map((n) => [`u${n}`, 50000]));

function setup(start: Record<string, number> = { u0: 5000, u1: 5000, u2: 5000 }) {
    return coinSetup(start);
}

const bronze3x = { tier: "bronze", format: "3x" };

const matchedRoom = (queue: { status: string; roomCode?: string }) =>
    queue.status === "matched" ? (queue.roomCode ?? "") : "";

describe("Coin table matchmaking", () => {
    test("seats a table once three players wait at Bronze 3x, taking every entry", async () => {
        const { service, rooms, money, started } = setup();
        expect(await service.join(felix, bronze3x)).toMatchObject({
            status: "waiting",
            waiting: 1,
            players: 3,
        });
        expect(await service.join(rosa, bronze3x)).toMatchObject({ waiting: 2 });
        const third = await service.join(kai, bronze3x);
        expect(third).toMatchObject({ status: "matched", tier: "bronze", format: "3x" });
        const code = matchedRoom(third);
        expect(await service.status(felix)).toEqual(third);
        expect(started).toEqual([code]);
        const room = await rooms.get(code);
        expect(room).toMatchObject({
            status: "playing",
            coinTable: { tier: "bronze", format: "3x", entry: 1000, pot: 3000 },
            settings: { maxPlayers: 3, timeLimit: "10m", visibility: "private" },
        });
        expect(room.seats.map((s) => s.name)).toEqual(["P0", "P1", "P2"]);
        expect(money.coins("u0")).toBe(4000);
    });
    test("players only match in the same tier and size, and can leave the queue", async () => {
        const { service } = setup();
        await service.join(felix, bronze3x);
        await service.join(rosa, { tier: "silver", format: "3x" });
        await service.join(kai, { tier: "bronze", format: "4x" });
        expect(await service.status(felix)).toMatchObject({ status: "waiting", waiting: 1 });
        expect(await service.leave(felix)).toEqual({ status: "idle" });
        expect(await service.status(felix)).toEqual({ status: "idle" });
    });
    test("an unverified email can't queue for a Coin table", async () => {
        const { service } = setup();
        const error = await service
            .join({ ...felix, emailVerified: false }, bronze3x)
            .catch((e: unknown) => e);
        expect(error).toMatchObject({ code: "EMAIL_NOT_VERIFIED", status: 403 });
        expect(await service.status(felix)).toEqual({ status: "idle" });
    });
    test("a player who can't afford the entry can't queue", async () => {
        const { service } = setup({ u0: 500 });
        const error = await service.join(felix, bronze3x).catch((e: unknown) => e);
        expect(error).toMatchObject({ code: "NOT_ENOUGH_COINS", status: 409 });
    });
    test("skips a player far outside the rating window, keeping join order for the rest", async () => {
        const { service, rated, rooms } = coinSetup(rich);
        rated.set("u1", 2000);
        rated.set("u3", 1250);
        await service.join(felix, bronze3x);
        await service.join(rosa, bronze3x);
        await service.join(kai, bronze3x);
        expect(await service.status(kai)).toMatchObject({ status: "waiting", waiting: 3 });
        const matched = await service.join(ana, bronze3x);
        const room = await rooms.get(matchedRoom(matched));
        expect(room.seats.map((s) => s.playerId)).toEqual(["u0", "u2", "u3"]);
        expect(await service.status(rosa)).toMatchObject({ status: "waiting", waiting: 1 });
    });
    test("the rating window widens with wait time until the table fills", async () => {
        const { service, rated, clock } = coinSetup(rich);
        rated.set("u2", 1650);
        await service.join(felix, bronze3x);
        await service.join(rosa, bronze3x);
        await service.join(kai, bronze3x);
        clock.now += 59000;
        expect(await service.status(kai)).toMatchObject({ status: "waiting" });
        clock.now += 1000;
        expect(await service.status(kai)).toMatchObject({ status: "matched" });
    });
    test("the same two players share at most pairCapPerHour tables in a rolling hour", async () => {
        const { service, rooms, clock, queue } = coinSetup(rich, {
            "coinTables.pairCapPerHour": 1,
        });
        await service.join(felix, bronze3x);
        await service.join(rosa, bronze3x);
        const first = await service.join(kai, bronze3x);
        await rooms.setStatus(matchedRoom(first), "finished", null);
        expect(queue.pairs.get("u0:u1")).toEqual([1000]);
        for (const p of [felix, rosa, kai, ana]) await service.join(p, bronze3x);
        expect(await service.status(ana)).toMatchObject({ status: "waiting", waiting: 4 });
        const again = await service.join(ben, bronze3x);
        const room = await rooms.get(matchedRoom(again));
        expect(room.seats.map((s) => s.playerId)).toEqual(["u0", "u3", "u4"]);
        expect(await service.join(cy, bronze3x)).toMatchObject({ status: "waiting", waiting: 3 });
        clock.now += 60 * 60000;
        expect(await service.status(rosa)).toMatchObject({ status: "waiting" });
        clock.now += 1;
        expect(await service.status(rosa)).toMatchObject({ status: "matched" });
    });
    test("4x Teams puts the closest rating sums on opposite teams", async () => {
        const { service, rated, rooms } = coinSetup(rich, {
            "coinTables.ratingWindow": { points: 1000, growthPerSecond: 0 },
        });
        const teams = { tier: "bronze", format: "4x-teams" };
        for (const [n, rating] of [1000, 1010, 1300, 1310].entries()) rated.set(`u${n}`, rating);
        for (const p of [felix, rosa, kai]) await service.join(p, teams);
        const room = await rooms.get(matchedRoom(await service.join(ana, teams)));
        const teamOf = (id: string) => room.seats.find((s) => s.playerId === id)?.team ?? null;
        expect([teamOf("u0"), teamOf("u3")]).toEqual([0, 0]);
        expect([teamOf("u1"), teamOf("u2")]).toEqual([1, 1]);
        expect(room.seats.map((s) => s.team)).toEqual([0, 1, 0, 1]);
    });
});

function finished(winnerSeats: number[], away: number[] = []): MatchRecord {
    return {
        matchId: "m1",
        seats: [0, 1, 2].map((seat) => ({
            seat,
            playerId: `u${seat}`,
            isBot: false,
            away: away.includes(seat),
        })),
        state: {
            settings: { teams: null },
            result: {
                reason: "goal",
                winnerSeats,
                standings: [1, 0, 2].map((seat) => ({
                    seat,
                    netWorth: 0,
                    completeSets: 0,
                    bank: 0,
                })),
            },
        },
    } as unknown as MatchRecord;
}

const bronzeRoom = { coinTable: { tier: "bronze", format: "3x", entry: 1000, pot: 3000 } } as Room;

describe("Coin table payouts", () => {
    test("the pot goes to winners still at the table, split evenly", () => {
        expect(payoutSeats(finished([1]))).toEqual([1]);
        expect(payoutSeats(finished([2, 0]))).toEqual([0, 2]);
        expect(payoutSeats(finished([1], [1]))).toEqual([0]);
        expect(splitPot(3000, 1)).toEqual([3000]);
        expect(splitPot(4001, 2)).toEqual([2001, 2000]);
    });
    test("settling pays the winner and a Shield refunds a loser's entry", async () => {
        const { service, money } = setup({});
        money.give("u2", "shield", 1);
        await service.settle(finished([1]), bronzeRoom);
        const moves = money.ledger.filter((r) => r.reason !== "seed");
        expect(moves.map((r) => `${r.reason} ${r.userId} ${r.delta}`)).toEqual([
            "coinTable.win u1 3000",
            "shield.used u2 -1",
            "coinTable.shieldRefund u2 1000",
        ]);
        expect(money.coins("u0")).toBe(0);
    });
    test("a loser who left (Away at the end) forfeits the entry even with a Shield", async () => {
        const { service, money } = setup({});
        money.give("u2", "shield", 1);
        money.give("u0", "shield", 1);
        await service.settle(finished([1], [2]), bronzeRoom);
        const moves = money.ledger.filter((r) => r.reason !== "seed");
        expect(moves.map((r) => `${r.reason} ${r.userId} ${r.delta}`)).toEqual([
            "coinTable.win u1 3000",
            "shield.used u0 -1",
            "coinTable.shieldRefund u0 1000",
        ]);
        const u2Shields = money.ledger.filter((r) => r.userId === "u2" && r.currency === "shield");
        expect(u2Shields.reduce((sum, r) => sum + r.delta, 0)).toBe(1);
    });
    test("settling rates the match once: the winner gains, the last place loses", async () => {
        const { service, money, rated } = setup({});
        await service.settle(finished([1]), bronzeRoom);
        await service.settle(finished([1]), bronzeRoom);
        expect(rated.rows.map((r) => [r.userId, r.rating])).toEqual([
            ["u0", 1200],
            ["u1", 1216],
            ["u2", 1184],
        ]);
        expect(money.ledger.filter((r) => r.reason === "coinTable.win")).toHaveLength(1);
    });
    test("a payout that fails writes nothing, and re-settling pays everyone exactly once", async () => {
        const { service, money } = setup({});
        money.give("u2", "shield", 1);
        money.failNextPayout.armed = true;
        const failed = await service.settle(finished([1]), bronzeRoom).catch((e: unknown) => e);
        expect(failed).toBeInstanceOf(Error);
        expect(money.ledger.filter((r) => r.reason !== "seed")).toEqual([]);
        await service.settle(finished([1]), bronzeRoom);
        await service.settle(finished([1]), bronzeRoom);
        const moves = money.ledger.filter((r) => r.reason !== "seed");
        expect(moves.map((r) => `${r.reason} ${r.userId} ${r.delta}`)).toEqual([
            "coinTable.win u1 3000",
            "shield.used u2 -1",
            "coinTable.shieldRefund u2 1000",
        ]);
    });
    test("a rating failure is logged and never undoes the payout", async () => {
        const { service, money, rated } = setup({});
        rated.ratings.rate = () => Promise.reject(new Error("database down"));
        await service.settle(finished([1]), bronzeRoom);
        expect(money.coins("u1")).toBe(3000);
    });
});
describe("/api/v1/coin-tables routes", () => {
    test("lists tiers and sizes, and the queue needs a session", async () => {
        const { service } = setup();
        const app = (who: Player | null) =>
            buildTestApp({
                coinTables: { lookupPlayer: () => Promise.resolve(who), coinTables: service },
            });
        const catalogue = await request(app(null)).get("/api/v1/coin-tables").expect(200);
        expect(
            (
                catalogue.body.tiers as {
                    entry: number;
                }[]
            ).map((t) => t.entry)
        ).toEqual([1000, 2000, 4000, 8000]);
        await request(app(null)).post("/api/v1/coin-tables/queue").send(bronze3x).expect(401);
        const queued = await request(app(felix))
            .post("/api/v1/coin-tables/queue")
            .send(bronze3x)
            .expect(200);
        expect(queued.body.queue).toMatchObject({ status: "waiting", waiting: 1 });
        const left = await request(app(felix)).delete("/api/v1/coin-tables/queue").expect(200);
        expect(left.body.queue).toEqual({ status: "idle" });
    });
});
