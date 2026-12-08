import type { Intent, GameState } from "@/engine";

export type PuzzleGoal =
    | {
          kind: "win";
      }
    | {
          kind: "collect";
          amount: number;
      }
    | {
          kind: "completeSets";
          count: number;
      }
    | {
          kind: "bank";
          amount: number;
      }
    | {
          kind: "steal";
      };

export interface GuideStep {
    intent: Intent;
    say: string;
}

export interface Puzzle {
    id: string;
    kind: "tutorial" | "daily";
    title: string;
    brief: string;
    goal: PuzzleGoal;
    hints: string[];
    steps?: GuideStep[];
    seat: number;
    seats: {
        name: string;
        image: string | null;
    }[];
    state: GameState;
}

export type PuzzleStatus = "playing" | "solved" | "failed";

export interface PuzzleSession {
    version: number;
    id: string;
    playerId: string;
    puzzleId: string;
    kind: Puzzle["kind"];
    day: string | null;
    attempt: number | null;
    startedAt: number;
    state: GameState;
    status: PuzzleStatus;
    moves: Intent["kind"][];
    progress: {
        collected: number;
        stolen: number;
    };
}
