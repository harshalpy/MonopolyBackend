import { scenario } from "./engine/helpers";
import { describe, expect, test } from "bun:test";
import { settle } from "@/modules/game/game.rules";
import type { MatchRecord } from "@/modules/game/game.types";

function record(over: Partial<MatchRecord> = {}): MatchRecord {
    const state = scenario([{ hand: [] }, { hand: [] }]);
    return {
        version: 1,
        matchId: "m1",
        roomCode: "ABCDEF",
        state,
        seats: state.players.map((p) => ({
            seat: p.seat,
            playerId: p.playerId,
            name: `P${p.seat}`,
            image: null,
            isBot: false,
            botLevel: "normal",
            away: false,
            idleTurns: 0,
            connected: true,
        })),
        settings: {
            maxPlayers: 4,
            timeLimit: "untilWin",
            turnSeconds: 30,
            responseSeconds: 10,
            visibility: "private",
            teams: false,
            setsToWin: 3,
            cashToWin: 15,
        },
        startedAt: 0,
        clockEndsAt: null,
        timeUpDue: false,
        turnNumber: state.turn.number,
        turnEndsAt: 30_000,
        turnRemainingMs: null,
        promptEndsAt: null,
        ...over,
    };
}

describe("settle turn clock", () => {
    test("a prompt pauses the turn clock and resumes the leftover time after", () => {
        const match = record({ turnEndsAt: 30_000, turnRemainingMs: null });
        match.state.phase = "pending";
        settle(match, 12_000, []);
        expect(match.turnEndsAt).toBeNull();
        expect(match.turnRemainingMs).toBe(18_000);
        expect(match.promptEndsAt).toBe(22_000);

        match.state.phase = "playing";
        settle(match, 22_000, []);
        expect(match.turnRemainingMs).toBeNull();
        expect(match.turnEndsAt).toBe(40_000);
        expect(match.promptEndsAt).toBeNull();
    });

    test("a stale turn timer token from before the pause does not match after resume", () => {
        const before = record({ turnEndsAt: 30_000 });
        const stale = `${before.turnNumber}:${before.turnEndsAt}`;
        before.state.phase = "pending";
        settle(before, 10_000, []);
        before.state.phase = "playing";
        settle(before, 20_000, []);
        expect(`${before.turnNumber}:${before.turnEndsAt}`).not.toBe(stale);
        expect(before.turnEndsAt).toBe(40_000);
    });
});
