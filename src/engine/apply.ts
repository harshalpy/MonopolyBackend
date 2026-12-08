import { bank, lay, moveWild } from "./rules/plays";
import { checkGoal, finishOnTime } from "./rules/win";
import { playAction, playRent } from "./rules/actions";
import { RuleFailure, fail, type Draft } from "./draft";
import { pay, respond, timeoutPending } from "./rules/pending";
import { place, moveUpgrade, bankUpgrade } from "./rules/placement";
import type { Intent, GameState, ApplyResult, SystemIntent } from "./types";
import { endTurn, discard, forceEndTurn, endTurnWhenOutOfPlays } from "./rules/turn";

function requirePhase(state: GameState, phase: GameState["phase"], seat: number, ownTurn: boolean) {
    if (state.phase !== phase)
        fail("WRONG_PHASE", `This can't be done while the match is ${state.phase}`);
    if (ownTurn && state.turn.seat !== seat) fail("NOT_YOUR_TURN", "Wait for your turn");
}

function run(draft: Draft, seat: number, intent: Intent) {
    const { state } = draft;
    switch (intent.kind) {
        case "respond":
            requirePhase(state, "pending", seat, false);
            respond(draft, seat, intent.targetSeat, intent.vetoCardId);
            return;
        case "pay":
            requirePhase(state, "pending", seat, false);
            pay(draft, seat, intent.cardIds);
            return;
        case "discard":
            requirePhase(state, "discarding", seat, true);
            discard(draft, seat, intent.cardIds);
            return;
        case "bank":
        case "lay":
        case "moveWild":
        case "place":
        case "moveUpgrade":
        case "bankUpgrade":
        case "action":
        case "rent":
        case "endTurn":
            requirePhase(state, "playing", seat, true);
            runPlay(draft, seat, intent);
    }
}

function runPlay(
    draft: Draft,
    seat: number,
    intent: Exclude<
        Intent,
        {
            kind: "respond" | "pay" | "discard";
        }
    >
) {
    switch (intent.kind) {
        case "bank":
            bank(draft, seat, intent);
            return;
        case "lay":
            lay(draft, seat, intent);
            return;
        case "moveWild":
            moveWild(draft, seat, intent);
            return;
        case "place":
            place(draft, seat, intent);
            return;
        case "moveUpgrade":
            moveUpgrade(draft, seat, intent);
            return;
        case "bankUpgrade":
            bankUpgrade(draft, seat, intent);
            return;
        case "action":
            playAction(draft, seat, intent);
            return;
        case "rent":
            playRent(draft, seat, intent);
            return;
        case "endTurn":
            endTurn(draft);
    }
}

function attempt(state: GameState, mutate: (draft: Draft) => void): ApplyResult {
    if (state.phase === "finished") {
        return { ok: false, error: { code: "MATCH_FINISHED", message: "The match is over" } };
    }
    const draft: Draft = { state: structuredClone(state), events: [] };
    try {
        mutate(draft);
    } catch (error) {
        if (error instanceof RuleFailure)
            return { ok: false, error: { code: error.code, message: error.message } };
        throw error;
    }
    draft.state.version += 1;
    return { ok: true, state: draft.state, events: draft.events };
}

export function apply(state: GameState, seat: number, intent: Intent): ApplyResult {
    return attempt(state, (draft) => {
        run(draft, seat, intent);
        checkGoal(draft, seat);
        endTurnWhenOutOfPlays(draft);
    });
}

export function applySystem(state: GameState, intent: SystemIntent): ApplyResult {
    return attempt(state, (draft) => {
        if (intent.kind === "timeUp") {
            finishOnTime(draft);
            return;
        }
        if (draft.state.phase === "pending") timeoutPending(draft);
        else forceEndTurn(draft);
        checkGoal(draft, draft.state.turn.seat);
        endTurnWhenOutOfPlays(draft);
    });
}
