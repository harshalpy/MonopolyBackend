import type { Room, Seat } from "./rooms.types";

const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export const TEAM_SIZE = 2;

export function randomCode() {
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

export const renumber = (seats: Seat[]) => seats.map((seat, index) => ({ ...seat, seat: index }));

export const teamCount = (seats: Seat[], team: 0 | 1) =>
    seats.filter((s) => s.team === team).length;

export function syncTeams(room: Room) {
    for (const seat of room.seats) {
        if (!room.settings.teams) delete seat.team;
        else seat.team ??= teamCount(room.seats, 0) <= teamCount(room.seats, 1) ? 0 : 1;
    }
    return room;
}

export function interleaveTeams(seats: Seat[]): Seat[] {
    const a = seats.filter((s) => s.team === 0);
    const b = seats.filter((s) => s.team === 1);
    if (a.length !== TEAM_SIZE || b.length !== TEAM_SIZE) return seats;
    return renumber(a.flatMap((seat, i) => [seat, b[i] ?? seat]));
}
