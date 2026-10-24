import type { MatchRecord, SeatMeta } from "./game.types";
import {
    applySystem,
    projectView,
    filterEvents,
    listPlayerIntents,
    type Intent,
    type Moment,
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
    if (record.timeUpDue && state.phase !== "pending" && state.phase !== "finished") {
        const ended = applySystem(state, { kind: "timeUp" });
        if (ended.ok) {
            record.state = ended.state;
            events.push(...ended.events);
        }
    }
    if (record.state.phase === "finished") {
        record.turnEndsAt = null;
        record.promptEndsAt = null;
        return;
    }
    if (record.state.turn.number !== record.turnNumber) {
        record.turnNumber = record.state.turn.number;
        record.turnEndsAt = record.settings.turnSeconds
            ? now + record.settings.turnSeconds * 1000
            : null;
    }
    record.promptEndsAt =
        record.state.phase === "pending" ? now + record.settings.responseSeconds * 1000 : null;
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
    moments: Moment[];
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
    events: readonly EngineEvent[],
    moments: Moment[] = []
): SeatPayload {
    return {
        type: "game.state",
        matchId: record.matchId,
        view: projectView(record.state, seat),
        legal: record.seats[seat]?.away ? [] : listPlayerIntents(record.state, seat),
        events: filterEvents(events, seat, record.state.settings.teams),
        moments,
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
