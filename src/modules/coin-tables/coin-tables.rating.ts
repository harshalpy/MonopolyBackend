import type { MatchRecord } from "@/modules/game/game.types";

export interface RatedSeat {
    playerId: string;
    place: number;
    away: boolean;
    team: number | null;
}

export function ratedSeats(record: MatchRecord): RatedSeat[] {
    const result = record.state.result;
    if (!result) return [];
    const teams = record.state.settings.teams;
    const winners = new Set(result.winnerSeats);
    const last = record.seats.length + 1;
    const placeOf = (seat: number) => {
        const index = result.standings.findIndex((s) => s.seat === seat);
        return index < 0 ? last - 1 : index + 1;
    };
    return record.seats.flatMap((s) => {
        if (!s.playerId || s.isBot) return [];
        const place = s.away ? last : winners.has(s.seat) ? 0 : placeOf(s.seat);
        return [{ playerId: s.playerId, place, away: s.away, team: teams?.[s.seat] ?? null }];
    });
}

const expected = (rating: number, opponent: number) => 1 / (1 + 10 ** ((opponent - rating) / 400));

const score = (place: number, opponent: number) =>
    place < opponent ? 1 : place > opponent ? 0 : 0.5;

function freeForAll(seats: RatedSeat[], current: Map<string, number>, k: number) {
    const rating = (s: RatedSeat) => current.get(s.playerId) ?? 0;
    const next = new Map<string, number>();
    for (const seat of seats) {
        const opponents = seats.filter((o) => o !== seat);
        const gained = opponents.reduce(
            (sum, o) => sum + score(seat.place, o.place) - expected(rating(seat), rating(o)),
            0
        );
        next.set(seat.playerId, Math.round(rating(seat) + (k * gained) / opponents.length));
    }
    return next;
}

function teamsOf(seats: RatedSeat[], current: Map<string, number>) {
    const ids = [...new Set(seats.map((s) => s.team))];
    if (ids.length !== 2 || ids.includes(null)) return null;
    const summary = (team: number | null) => {
        const members = seats.filter((s) => s.team === team);
        const total = members.reduce((sum, s) => sum + (current.get(s.playerId) ?? 0), 0);
        return {
            team,
            rating: total / members.length,
            place: Math.min(...members.map((s) => s.place)),
        };
    };
    return ids.map(summary);
}

export function nextRatings(
    seats: RatedSeat[],
    current: Map<string, number>,
    k: number
): Map<string, number> {
    const teams = teamsOf(seats, current);
    if (!teams) return freeForAll(seats, current, k);
    const next = new Map<string, number>();
    for (const seat of seats) {
        const own = teams.find((t) => t.team === seat.team);
        const other = teams.find((t) => t.team !== seat.team);
        if (!own || !other) continue;
        const won = seat.away ? 0 : score(own.place, other.place);
        const before = current.get(seat.playerId) ?? 0;
        next.set(
            seat.playerId,
            Math.round(before + k * (won - expected(own.rating, other.rating)))
        );
    }
    return next;
}

const sumOf = (
    players: {
        rating: number;
    }[]
) => players.reduce((sum, p) => sum + p.rating, 0);

function splitBy<T>(players: T[], mask: number) {
    return {
        a: players.filter((_, i) => (mask >> i) & 1),
        b: players.filter((_, i) => !((mask >> i) & 1)),
    };
}

const bitCount = (mask: number) => mask.toString(2).replaceAll("0", "").length;

export function balanceTeams<
    T extends {
        rating: number;
    },
>(players: T[]): T[] {
    const size = players.length / 2;
    if (!Number.isInteger(size) || size < 1) return players;
    let best = splitBy(
        players,
        players.reduce((mask, _, i) => (i % 2 === 0 ? mask | (1 << i) : mask), 0)
    );
    const gap = (split: typeof best) => Math.abs(sumOf(split.a) - sumOf(split.b));
    for (let mask = 1; mask < 1 << players.length; mask += 2) {
        if (bitCount(mask) !== size) continue;
        const split = splitBy(players, mask);
        if (gap(split) < gap(best)) best = split;
    }
    const { a, b } = best;
    return a.flatMap((player, i) => [player, b[i] ?? player]);
}
