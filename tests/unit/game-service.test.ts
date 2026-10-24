import { loadEnv } from "@/config/env";
import { baseEnvVars } from "../helpers";
import { createLogger } from "@/lib/logger";
import { describe, expect, test } from "bun:test";
import { actingSeats } from "@/modules/game/game.rules";
import type { Room } from "@/modules/rooms/rooms.types";
import type { LoggedEvent } from "@/modules/game/game.types";
import { createGameService } from "@/modules/game/service/game";
import { createConfigService } from "@/modules/config/service/config";
import { createMatchStateRepository } from "@/modules/game/repository/game";
import { configRows, memoryStore, memoryTimers, memoryHistory } from "./fakes";

const logger = createLogger(loadEnv({ ...baseEnvVars }));

function room(seats: Room["seats"], settings: Partial<Room["settings"]> = {}): Room {
    return {
        version: 1,
        code: "ABCDEF",
        hostId: "p0",
        status: "playing",
        settings: {
            maxPlayers: 4,
            timeLimit: "untilWin",
            turnSeconds: 30,
            responseSeconds: 10,
            visibility: "private",
            teams: false,
            setsToWin: 3,
            cashToWin: 15,
            ...settings,
        },
        seats,
        matchId: "m1",
        createdAt: 0,
    };
}

const human = (seat: number) => ({
    seat,
    kind: "human" as const,
    playerId: `p${seat}`,
    name: `P${seat}`,
    image: null,
    botLevel: null,
    ready: true,
});

const bot = (seat: number) => ({
    seat,
    kind: "bot" as const,
    playerId: null,
    name: `Bot ${seat}`,
    image: "/bots/ava.jpg",
    botLevel: "normal" as const,
    ready: true,
});

function setup() {
    let time = 1000;
    const store = memoryStore();
    const timers = memoryTimers();
    const history = memoryHistory();
    const finished: string[] = [];
    const config = createConfigService({
        repository: configRows({ "bots.thinkMs": { min: 0, max: 0 } }),
        logger,
    });
    const game = createGameService({
        matches: createMatchStateRepository(store),
        timers,
        history,
        config,
        logger,
        onFinished: (record) => {
            finished.push(record.matchId);
            return Promise.resolve();
        },
        now: () => time,
        random: () => 0,
    });
    const advance = async (ms: number) => {
        time += ms;
        for (const timer of await timers.claimDue(time, 30000)) await game.handleTimer(timer);
    };
    const record = async () => {
        const found = await createMatchStateRepository(store).get("m1");
        if (!found) throw new Error("match m1 wasn't saved");
        return found;
    };
    return { game, timers, history, finished, advance, record, store };
}

describe("game service", () => {
    test("bots play a whole match through timers, and the result is saved once", async () => {
        const { game, history, finished, advance, record } = setup();
        await game.start(room([bot(0), bot(1), bot(2)]), "m1");
        for (let i = 0; i < 3000 && (await record()).state.phase !== "finished"; i++)
            await advance(10);
        expect((await record()).state.result?.reason).toBe("goal");
        expect(history.saved).toHaveLength(1);
        expect(finished).toEqual(["m1"]);
    });
    test("the match plays to the room's win goal", async () => {
        const { game, record } = setup();
        await game.start(room([bot(0), bot(1)], { setsToWin: 2, cashToWin: 20 }), "m1");
        expect((await record()).state.settings).toMatchObject({ setsToWin: 2, cashToWin: 20 });
    });
    test("every event is logged and listeners hear each batch's moments", async () => {
        const { game, advance, record, history, store } = setup();
        const heard: string[] = [];
        game.subscribe((_record, _events, moments) => heard.push(...moments.map((m) => m.kind)));
        await game.start(room([bot(0), bot(1)]), "m1");
        for (let i = 0; i < 3000 && (await record()).state.phase !== "finished"; i++)
            await advance(10);
        const final = await record();
        expect(final.log).toBeUndefined();
        expect(store.data.get("match:m1")).not.toContain("match.won");
        const log = history.saved[0]?.log ?? [];
        expect(log).toHaveLength(store.lists.get("match:m1:log")?.length ?? -1);
        expect(log[0]?.event.type).toBe("cards.drawn");
        expect(log.at(-1)?.event.type).toBe("match.won");
        const starts = log.flatMap((e) => (e.event.type === "turn.started" ? [e.event.turn] : []));
        expect(starts.at(-1)).toBe(final.state.turn.number);
        expect(heard).toContain("setComplete");
    });
    test("a match saved with its log inside the record keeps those events first", async () => {
        const { game, history, store, record } = setup();
        await game.start(room([human(0), human(1)]), "m1");
        const live = await record();
        const legacy = (store.lists.get("match:m1:log") ?? []).map(
            (item) => JSON.parse(item) as LoggedEvent
        );
        store.data.set("match:m1", JSON.stringify({ ...live, log: legacy }));
        store.lists.delete("match:m1:log");
        await game.submit("m1", `p${live.state.turn.seat}`, { kind: "endTurn" });
        const log = await createMatchStateRepository(store).log(await record());
        expect(legacy.length).toBeGreaterThan(0);
        expect(log.slice(0, legacy.length)).toEqual(legacy);
        expect(log.slice(legacy.length).map((e) => e.event.type)).toContain("turn.started");
        expect(history.saved).toHaveLength(0);
    });
    test("bot moves wait a random think delay before the timer fires", async () => {
        let time = 1000;
        let roll = 0.25;
        const store = memoryStore();
        const timers = memoryTimers();
        const config = createConfigService({
            repository: configRows({ "bots.thinkMs": { min: 4000, max: 10000 } }),
            logger,
        });
        const game = createGameService({
            matches: createMatchStateRepository(store),
            timers,
            history: memoryHistory(),
            config,
            logger,
            onFinished: () => Promise.resolve(),
            now: () => time,
            random: () => roll,
        });
        await game.start(room([bot(0), bot(1)]), "m1");
        const first = timers.due.find((d) => d.timer.kind === "bot");
        expect(first?.at).toBe(1000 + 4000 + 0.25 * (10000 - 4000));
        roll = 1;
        time = first?.at ?? time;
        for (const timer of await timers.claimDue(time, 30000)) await game.handleTimer(timer);
        const next = timers.due.find((d) => d.timer.kind === "bot");
        expect(next?.at).toBe(time + 4000 + 1 * (10000 - 4000));
    });
    test("a human's intent is applied; an illegal one comes back as an engine error", async () => {
        const { game, record } = setup();
        await game.start(room([human(0), human(1)]), "m1");
        const turnSeat = (await record()).state.turn.seat;
        expect(
            await game.submit("m1", `p${(turnSeat + 1) % 2}`, { kind: "endTurn" })
        ).toMatchObject({ code: "NOT_YOUR_TURN" });
        expect(await game.submit("m1", `p${turnSeat}`, { kind: "endTurn" })).toBeNull();
        expect((await record()).state.turn.seat).not.toBe(turnSeat);
        const stranger = await game
            .submit("m1", "stranger", { kind: "endTurn" })
            .catch((e: unknown) => e);
        expect(stranger).toMatchObject({ code: "FORBIDDEN" });
    });
    test("missed turn timers mark a seat Away, a bot plays for it, and 'back' returns control", async () => {
        const { game, record, advance } = setup();
        await game.start(room([human(0), human(1)], { turnSeconds: 30 }), "m1");
        for (let i = 0; i < 8; i++) await advance(30000);
        const seats = (await record()).seats;
        expect(seats.some((s) => s.away)).toBe(true);
        const away = seats.find((s) => s.away);
        if (!away?.playerId) throw new Error("expected an Away human seat");
        await game.setBack("m1", away.playerId);
        expect((await record()).seats[away.seat]).toMatchObject({ away: false, idleTurns: 0 });
    });
    test("a disconnected seat is held, then a bot takes over", async () => {
        const { game, record, advance } = setup();
        await game.start(room([human(0), human(1)], { turnSeconds: null }), "m1");
        await game.setConnected("m1", "p1", true);
        await game.setConnected("m1", "p1", false);
        await advance(89000);
        expect((await record()).seats[1]?.away).toBe(false);
        await advance(2000);
        expect((await record()).seats[1]?.away).toBe(true);
    });
    test("the match clock ends a timed match on net worth", async () => {
        const { game, record, advance } = setup();
        await game.start(room([human(0), human(1)], { timeLimit: "10m", turnSeconds: null }), "m1");
        expect((await record()).clockEndsAt).toBe(1000 + 600000);
        await advance(600000);
        expect((await record()).state.result?.reason).toBe("timeUp");
    });
    test("snapshots are only for seated players and never show another hand", async () => {
        const { game, record } = setup();
        await game.start(room([human(0), human(1)]), "m1");
        const snapshot = await game.snapshotFor("m1", "p0");
        const otherHand = (await record()).state.players[1]?.hand ?? [];
        expect(snapshot?.view.you.seat).toBe(0);
        const turnSeat = (await record()).state.turn.seat;
        const mine = await game.snapshotFor("m1", `p${turnSeat}`);
        expect(mine?.legal).toContainEqual({ kind: "endTurn" });
        expect(
            otherHand.some((id) => JSON.stringify(snapshot?.view.players).includes(`"${id}"`))
        ).toBe(false);
        expect(await game.snapshotFor("m1", "stranger")).toBeNull();
        expect(actingSeats(await record())).toEqual([(await record()).state.turn.seat]);
    });
});
