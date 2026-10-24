import { DEFAULT_GOALS } from "@/engine";
import type { MatchSettings } from "@/engine";
import { simulateMatch } from "@/engine/simulate";

const total = Number(process.argv[2] ?? 10000);

const formats: {
    seats: number;
    teams: number[] | null;
    timed: boolean;
}[] = [
    { seats: 2, teams: null, timed: false },
    { seats: 3, teams: null, timed: true },
    { seats: 4, teams: null, timed: false },
    { seats: 4, teams: [0, 1, 0, 1], timed: true },
    { seats: 5, teams: null, timed: false },
];

const tally = { goal: 0, timeUp: 0, unfinished: 0, problems: 0, moves: 0 };

const started = performance.now();

for (let i = 0; i < total; i++) {
    const format = formats[i % formats.length] ?? { seats: 2, teams: null, timed: false };
    const settings: MatchSettings = {
        ...DEFAULT_GOALS,
        timeLimitMs: format.timed ? 600000 : null,
        teams: format.teams,
    };
    const result = simulateMatch({
        seed: `simulate-${i}`,
        seats: format.seats,
        levels: ["easy", "normal", "shark"],
        settings,
        clockMoves: format.timed ? 120 : 5000,
    });
    tally.moves += result.moves;
    if (result.problems.length > 0) {
        tally.problems += 1;
        process.stderr.write(`match ${i}: ${result.problems.join("; ")}\n`);
    }
    const reason = result.state.result?.reason ?? "unfinished";
    tally[reason] += 1;
}

const seconds = ((performance.now() - started) / 1000).toFixed(1);

process.stdout.write(
    `${total} matches in ${seconds}s: ${tally.goal} won on goal, ${tally.timeUp} on time, ` +
        `${tally.unfinished} unfinished, ${tally.problems} with invariant problems, ` +
        `${Math.round(tally.moves / total)} moves on average\n`
);
if (tally.problems > 0 || tally.unfinished > 0) process.exit(1);
