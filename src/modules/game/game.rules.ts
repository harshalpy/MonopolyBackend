import type { MatchRecord, SeatMeta } from "./game.types";
import {
    applySystem,
    projectView,
    filterEvents,
    listPlayerIntents,
    type Intent,
    type EngineEvent,
} from "@/engine";

export function actingSeats(record: MatchRecord): number[] {
    const { state } = record;
    if (state.phase === "finished") return [];
    if (state.phase !== "pending") return [state.turn.seat];
    return state.players
        .filter((p) => projectView(state, p.seat).prompts.length > 0)
        .map((p) => p.seat);
}

export const playsForBot = (seat: SeatMeta | undefined) =>
    seat !== undefined && (seat.isBot || seat.away);

export function settle(record: MatchRecord, now: number, events: EngineEvent[]) {
    const { state } = record;
    record.turnRemainingMs ??= null;
    if (record.timeUpDue && state.phase !== "pending" && state.phase !== "finished") {
        const ended = applySystem(state, { kind: "timeUp" });
        if (ended.ok) {
            record.state = ended.state;
            events.push(...ended.events);
        }
    }
    if (record.state.phase === "finished") {
        record.turnEndsAt = null;
        record.turnRemainingMs = null;
        record.promptEndsAt = null;
        return;
    }
    const turnChanged = record.state.turn.number !== record.turnNumber;
    if (turnChanged) {
        record.turnNumber = record.state.turn.number;
        record.turnRemainingMs = null;
        record.turnEndsAt = record.settings.turnSeconds
            ? now + record.settings.turnSeconds * 1000
            : null;
    }
    if (record.state.phase === "pending") {
        // Asking someone pauses the active turn clock; leftover time resumes after.
        if (record.turnEndsAt !== null) {
            record.turnRemainingMs = Math.max(0, record.turnEndsAt - now);
            record.turnEndsAt = null;
        }
        record.promptEndsAt = record.settings.responseSeconds
            ? now + record.settings.responseSeconds * 1000
            : null;
        return;
    }
    record.promptEndsAt = null;
    if (!turnChanged && record.turnRemainingMs !== null && record.settings.turnSeconds) {
        record.turnEndsAt = now + record.turnRemainingMs;
        record.turnRemainingMs = null;
    }
}

export function seatTotals(
    log: readonly {
        event: EngineEvent;
    }[],
    seat: number
) {
    let steals = 0;
    let vetoes = 0;
    let collected = 0;
    for (const { event } of log) {
        if (event.type === "cards.taken" && event.to === seat) steals += event.cardIds.length;
        if (event.type === "cards.swapped" && event.seatA === seat) steals += 1;
        if (event.type === "veto.played" && event.seat === seat) vetoes += 1;
        if (event.type === "payment.made" && event.to === seat) collected += event.amount;
    }
    return { steals, vetoes, collected };
}

export interface SeatPayload {
    type: "game.state";
    matchId: string;
    view: ReturnType<typeof projectView>;
    legal: Intent[];
    events: EngineEvent[];
    seats: Omit<SeatMeta, "idleTurns" | "botLevel">[];
    startedAt: number;
    deadlines: {
        turnEndsAt: number | null;
        promptEndsAt: number | null;
        clockEndsAt: number | null;
    };
}

export function payloadFor(
    record: MatchRecord,
    seat: number,
    events: readonly EngineEvent[]
): SeatPayload {
    return {
        type: "game.state",
        matchId: record.matchId,
        view: projectView(record.state, seat),
        legal: record.seats[seat]?.away ? [] : listPlayerIntents(record.state, seat),
        events: filterEvents(events, seat, record.state.settings.teams),
        seats: record.seats.map(({ seat: s, playerId, name, image, isBot, away, connected }) => ({
            seat: s,
            playerId,
            name,
            image,
            isBot,
            away,
            connected,
        })),
        startedAt: record.startedAt,
        deadlines: {
            turnEndsAt: record.turnEndsAt,
            promptEndsAt: record.promptEndsAt,
            clockEndsAt: record.clockEndsAt,
        },
    };
}
