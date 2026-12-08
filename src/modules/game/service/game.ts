import { AppError } from "@/lib/errors";
import type { Logger } from "@/lib/logger";
import type { Player } from "@/modules/players/player";
import type { Room } from "@/modules/rooms/rooms.types";
import type { ConfigService } from "@/modules/config/service/config";
import type { Timer, MatchRecord, LoggedEvent } from "@/modules/game/game.types";
import {
    settle,
    payloadFor,
    playsForBot,
    actingSeats,
    type SeatPayload,
} from "@/modules/game/game.rules";
import type {
    TimerRepository,
    MatchStateRepository,
    MatchHistoryRepository,
} from "@/modules/game/repository/game";
import {
    apply,
    seedRng,
    applySystem,
    createMatch,
    projectView,
    chooseIntent,
    listLegalIntents,
    type Intent,
    type EngineEvent,
    type EngineError,
} from "@/engine";

const TIME_LIMIT_MS = { "10m": 600000, "15m": 900000, "untilWin": null } as const;

export type GameListener = (record: MatchRecord, events: EngineEvent[]) => void;

interface Deps {
    matches: MatchStateRepository;
    timers: TimerRepository;
    history: MatchHistoryRepository;
    config: ConfigService;
    logger: Logger;
    onFinished: (record: MatchRecord, log: LoggedEvent[]) => Promise<void>;
    now?: () => number;
    random?: () => number;
}

type Change = (record: MatchRecord) => {
    events: EngineEvent[];
} | null;

export function createGameService(deps: Deps) {
    const { matches, timers, config, logger, now = Date.now, random = Math.random } = deps;
    const listeners = new Set<GameListener>();

    async function scheduleAfter(record: MatchRecord, previous: MatchRecord | null) {
        const at = now();
        if (
            record.turnEndsAt &&
            (record.turnNumber !== previous?.turnNumber ||
                record.turnEndsAt !== previous.turnEndsAt)
        ) {
            await timers.schedule(
                {
                    matchId: record.matchId,
                    kind: "turn",
                    token: `${record.turnNumber}:${record.turnEndsAt}`,
                },
                record.turnEndsAt
            );
        }
        if (record.promptEndsAt) {
            await timers.schedule(
                { matchId: record.matchId, kind: "prompt", token: String(record.version) },
                record.promptEndsAt
            );
        }
        if (actingSeats(record).some((seat) => playsForBot(record.seats[seat]))) {
            const { min, max } = await config.get("bots.thinkMs");
            await timers.schedule(
                { matchId: record.matchId, kind: "bot", token: String(record.version) },
                at + min + random() * (max - min)
            );
        }
    }

    /** Re-arm turn/prompt/bot/clock timers after a match is hydrated from Postgres. */
    async function reschedule(record: MatchRecord) {
        if (record.state.phase === "finished") return;
        if (record.clockEndsAt && record.clockEndsAt > now())
            await timers.schedule(
                { matchId: record.matchId, kind: "clock", token: "end" },
                record.clockEndsAt
            );
        await scheduleAfter(record, null);
    }

    async function afterSave(
        record: MatchRecord,
        previous: MatchRecord | null,
        events: EngineEvent[]
    ) {
        await scheduleAfter(record, previous);
        for (const listener of listeners) listener(record, events);
        if (record.state.phase === "finished" && previous?.state.phase !== "finished") {
            await finish(record);
        }
    }

    async function finish(record: MatchRecord) {
        const failed = (what: string) => (error: unknown) => {
            const message = error instanceof Error ? error.message : "unknown error";
            logger.error({ matchId: record.matchId, err: { message } }, what);
        };
        const log = await matches.log(record).catch((error: unknown) => {
            failed("Couldn't read the match log")(error);
            return record.log ?? [];
        });
        await deps.history
            .saveFinished(record, log, now())
            .catch(failed("Couldn't save the finished match"));
        await deps.onFinished(record, log);
    }

    async function mutate(matchId: string, change: Change) {
        for (let attempt = 0; attempt < 5; attempt++) {
            const previous = await matches.get(matchId);
            if (!previous) throw AppError.notFound("That match has ended");
            const record = structuredClone(previous);
            const result = change(record);
            if (!result) return previous;
            const at = now();
            settle(record, at, result.events);
            const logged = result.events.map((event) => ({ at, event }));
            record.version = previous.version + 1;
            if (await matches.save(record, logged)) {
                await afterSave(record, previous, result.events);
                return record;
            }
        }
        throw AppError.conflict("The match changed too quickly; try again");
    }

    function applyResult(record: MatchRecord, result: ReturnType<typeof apply>) {
        if (!result.ok) return null;
        record.state = result.state;
        return { events: result.events };
    }

    async function start(room: Room, matchId: string) {
        const [setsChoice, cashChoice] = await Promise.all([
            config.get("rooms.setsToWin"),
            config.get("rooms.cashToWin"),
        ]);
        const goals: Partial<Room["settings"]> = room.settings;
        const setsToWin = goals.setsToWin ?? setsChoice.default;
        const cashToWin = goals.cashToWin ?? cashChoice.default;
        const teams = room.settings.teams && room.seats.length === 4 ? [0, 1, 0, 1] : null;
        const seats = room.seats.map((s) => ({
            playerId: s.playerId ?? `bot-${s.seat}`,
            isBot: s.kind === "bot",
        }));
        const seed = Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) =>
            n.toString(16)
        ).join("");
        const timeLimitMs = TIME_LIMIT_MS[room.settings.timeLimit];
        const draft = createMatch({
            matchId,
            seed,
            seats,
            settings: { setsToWin, cashToWin, timeLimitMs, teams },
        });
        const startedAt = now();
        const record: MatchRecord = {
            version: 1,
            matchId,
            roomCode: room.code,
            state: draft.state,
            seats: room.seats.map((s) => ({
                seat: s.seat,
                playerId: s.playerId,
                name: s.name,
                image: s.image,
                isBot: s.kind === "bot",
                botLevel: s.botLevel ?? "normal",
                away: false,
                idleTurns: 0,
                connected: true,
            })),
            settings: room.settings,
            startedAt,
            clockEndsAt: timeLimitMs ? startedAt + timeLimitMs : null,
            timeUpDue: false,
            turnNumber: -1,
            turnEndsAt: null,
            turnRemainingMs: null,
            promptEndsAt: null,
        };
        settle(record, startedAt, draft.events);
        const logged = draft.events.map((event) => ({ at: startedAt, event }));
        if (!(await matches.create(record, logged)))
            throw AppError.conflict("That match already exists");
        if (record.clockEndsAt)
            await timers.schedule({ matchId, kind: "clock", token: "end" }, record.clockEndsAt);
        await afterSave(record, null, draft.events);
        return record;
    }

    async function submit(
        matchId: string,
        playerId: string,
        intent: Intent
    ): Promise<EngineError | null> {
        let error: EngineError | null = null;
        await mutate(matchId, (record) => {
            const seat = record.seats.find((s) => s.playerId === playerId);
            if (!seat) throw AppError.forbidden("You aren't playing in this match");
            const result = apply(record.state, seat.seat, intent);
            if (!result.ok) {
                error = result.error;
                return null;
            }
            seat.idleTurns = 0;
            return applyResult(record, result);
        });
        return error;
    }

    function botMove(record: MatchRecord) {
        const seat = actingSeats(record).find((s) => playsForBot(record.seats[s]));
        const meta = seat === undefined ? undefined : record.seats[seat];
        if (seat === undefined || !meta) return null;
        const rng = seedRng(`${record.matchId}:${record.version}:${seat}`);
        const [intent] = chooseIntent(
            meta.botLevel,
            projectView(record.state, seat),
            listLegalIntents(record.state, seat),
            rng
        );
        return applyResult(
            record,
            intent
                ? apply(record.state, seat, intent)
                : applySystem(record.state, { kind: "timeout" })
        );
    }

    function onTurnTimeout(record: MatchRecord, token: string, awayAfter: number) {
        const { state } = record;
        if (
            `${state.turn.number}:${record.turnEndsAt}` !== token ||
            (state.phase !== "playing" && state.phase !== "discarding")
        )
            return null;
        const seat = record.seats[state.turn.seat];
        if (seat && !seat.isBot && !seat.away) {
            seat.idleTurns += 1;
            seat.away = seat.idleTurns >= awayAfter;
        }
        return applyResult(record, applySystem(state, { kind: "timeout" }));
    }

    function onHold(record: MatchRecord, playerId: string) {
        const seat = record.seats.find((s) => s.playerId === playerId);
        if (!seat || seat.connected || seat.away) return null;
        seat.away = true;
        return { events: [] };
    }

    function onPrompt(record: MatchRecord, token: string) {
        if (String(record.version) !== token || record.state.phase !== "pending") return null;
        return applyResult(record, applySystem(record.state, { kind: "timeout" }));
    }

    async function handleTimer(timer: Timer) {
        const awayAfter = await config.get("game.awayAfterIdleTurns");
        const current = await matches.get(timer.matchId);
        if (!current || current.state.phase === "finished") return;
        await mutate(timer.matchId, (record) => {
            switch (timer.kind) {
                case "clock":
                    record.timeUpDue = true;
                    return { events: [] };
                case "turn":
                    return onTurnTimeout(record, timer.token, awayAfter);
                case "prompt":
                    return onPrompt(record, timer.token);
                case "bot":
                    return String(record.version) === timer.token ? botMove(record) : null;
                case "hold":
                    return onHold(record, timer.token);
            }
        });
    }

    async function setConnected(matchId: string, playerId: string, connected: boolean) {
        await mutate(matchId, (record) => {
            const seat = record.seats.find((s) => s.playerId === playerId);
            if (!seat || seat.connected === connected) return null;
            seat.connected = connected;
            return { events: [] };
        });
        if (!connected) {
            const holdMs = (await config.get("game.seatHoldSeconds")) * 1000;
            await timers.schedule({ matchId, kind: "hold", token: playerId }, now() + holdMs);
        }
    }

    const refreshSeat = (matchId: string, player: Player) =>
        mutate(matchId, (record) => {
            const seat = record.seats.find((s) => s.playerId === player.id);
            if (!seat) return null;
            if (seat.name === player.name && seat.image === player.image) return null;
            seat.name = player.name;
            seat.image = player.image;
            return { events: [] };
        });
    const setBack = (matchId: string, playerId: string) =>
        mutate(matchId, (record) => {
            const seat = record.seats.find((s) => s.playerId === playerId);
            if (!seat?.away) return null;
            seat.away = false;
            seat.idleTurns = 0;
            return { events: [] };
        });

    async function snapshotFor(matchId: string, playerId: string): Promise<SeatPayload | null> {
        const record = await matches.get(matchId);
        const seat = record?.seats.find((s) => s.playerId === playerId);
        return record && seat ? payloadFor(record, seat.seat, []) : null;
    }

    return {
        start,
        submit,
        handleTimer,
        setConnected,
        refreshSeat,
        setBack,
        snapshotFor,
        reschedule,
        subscribe: (listener: GameListener) => listeners.add(listener),
    };
}

export type GameService = ReturnType<typeof createGameService>;
