import { DAY_MS, dayOf } from "@/lib/time";

export interface DailyRewardRules {
    attempts: readonly number[];
    speedBonus: number;
    fullSpeedSeconds: number;
    noSpeedSeconds: number;
}

export interface StreakDay {
    coins: number;
    shield: boolean;
}

type StreakStatus = "claimed" | "earned" | "today" | "upcoming";

const baseFor = (rules: DailyRewardRules, attempt: number) =>
    rules.attempts[Math.min(attempt, rules.attempts.length) - 1] ?? 0;

export function speedFor(rules: DailyRewardRules, ms: number) {
    const span = rules.noSpeedSeconds - rules.fullSpeedSeconds;
    const share = span <= 0 ? 0 : (rules.noSpeedSeconds - ms / 1000) / span;
    const clamped = Math.min(1, Math.max(0, share));
    return Math.floor((rules.speedBonus * clamped) / 10) * 10;
}

const dayBefore = (day: string) => dayOf(Date.parse(day) - DAY_MS);

export function streakRun(solvedDays: readonly string[], today: string) {
    const solved = new Set(solvedDays);
    let day = solved.has(today) ? today : dayBefore(today);
    let run = 0;
    while (solved.has(day)) {
        run++;
        day = dayBefore(day);
    }
    return run;
}

export const slotFor = (timeline: readonly StreakDay[], run: number) =>
    run <= 0 ? 0 : (run - 1) % timeline.length;

export function timelineFor(timeline: readonly StreakDay[], run: number, solvedToday: boolean) {
    const today = solvedToday ? slotFor(timeline, run) : run % timeline.length;
    return timeline.map((slot, i) => {
        let status: StreakStatus = "upcoming";
        if (i < today) status = "claimed";
        else if (i === today) status = solvedToday ? "earned" : "today";
        return { day: i + 1, coins: slot.coins, shield: slot.shield, status };
    });
}

export function solveReward(
    rules: DailyRewardRules,
    timeline: readonly StreakDay[],
    solve: {
        attempt: number;
        ms: number;
        run: number;
    }
) {
    const slot = timeline[slotFor(timeline, solve.run)] ?? { coins: 0, shield: false };
    const base = baseFor(rules, solve.attempt);
    const speed = speedFor(rules, solve.ms);
    return {
        base,
        speed,
        streak: slot.coins,
        shield: slot.shield,
        streakDay: solve.run,
        coins: base + speed + slot.coins,
    };
}

export type SolveReward = ReturnType<typeof solveReward>;

export const withheld = (reward: SolveReward): SolveReward => ({
    ...reward,
    base: 0,
    speed: 0,
    streak: 0,
    shield: false,
    coins: 0,
});
