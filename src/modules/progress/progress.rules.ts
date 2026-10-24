import { DAY_MS, dayOf } from "@/lib/time";
import { completeDistrictIds } from "@/engine";
import { seatTotals } from "@/modules/game/game.rules";
import type { MatchRecord, LoggedEvent } from "@/modules/game/game.types";

export interface XpRules {
    finish: number;
    win: number;
    perSet: number;
    perSteal: number;
    perVeto: number;
    matchCap: number;
    dailyDeal: number;
}

export interface LevelRules {
    maxLevel: number;
    firstStepXp: number;
    stepGrowthXp: number;
    coinsPerLevel: number;
    milestones: readonly {
        level: number;
        coins: number;
    }[];
}

export interface MissionDef {
    id: string;
    title: string;
    counter: string;
    target: number;
    coins: number;
}

export interface AchievementDef {
    id: string;
    group: "growth" | "collection" | "social" | "gameplay";
    name: string;
    description: string;
    hidden: boolean;
    counter: string;
    tiers: readonly [number, number, number];
    coins: readonly [number, number, number];
}

export type Increments = Record<string, number>;

export function matchIncrements(
    record: MatchRecord,
    log: readonly LoggedEvent[],
    seat: number,
    coinTable: boolean
): Increments {
    const result = record.state.result;
    const player = record.state.players[seat];
    if (!result || !player) return {};
    const won = result.winnerSeats.includes(seat) ? 1 : 0;
    const totals = seatTotals(log, seat);
    const rent = log.filter(
        ({ event }) => event.type === "rent.charged" && event.seat === seat
    ).length;
    const districts = completeDistrictIds(player);
    const increments: Increments = {
        matches: 1,
        wins: won,
        sets: districts.length,
        steals: totals.steals,
        vetoes: totals.vetoes,
        rent,
        teamWins: record.state.settings.teams ? won : 0,
        coinWins: coinTable ? won : 0,
    };
    for (const district of districts) increments[`district:${district}`] = 1;
    return increments;
}

export function matchXp(rules: XpRules, increments: Increments) {
    const xp =
        rules.finish +
        rules.win * (increments.wins ?? 0) +
        rules.perSet * (increments.sets ?? 0) +
        rules.perSteal * (increments.steals ?? 0) +
        rules.perVeto * (increments.vetoes ?? 0);
    return Math.min(rules.matchCap, xp);
}

export const stepXp = (rules: LevelRules, level: number) =>
    rules.firstStepXp + rules.stepGrowthXp * (level - 1);

export function levelFor(rules: LevelRules, xp: number) {
    let level = 1;
    let floor = 0;
    while (level < rules.maxLevel && xp >= floor + stepXp(rules, level)) {
        floor += stepXp(rules, level);
        level++;
    }
    const next = level < rules.maxLevel ? floor + stepXp(rules, level) : null;
    return { level, xp, floor, next };
}

export const levelCoins = (rules: LevelRules, level: number) =>
    rules.milestones.find((m) => m.level === level)?.coins ?? rules.coinsPerLevel;

export const tiersReached = (def: AchievementDef, value: number) =>
    def.tiers.filter((threshold) => value >= threshold).length;

export function periodsOf(at: number) {
    const date = new Date(at);
    const day = dayOf(date);
    const thursday = new Date(
        Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
    );
    thursday.setUTCDate(thursday.getUTCDate() + 3 - ((thursday.getUTCDay() + 6) % 7));
    const yearStart = Date.UTC(thursday.getUTCFullYear(), 0, 1);
    const week = Math.ceil(((thursday.getTime() - yearStart) / DAY_MS + 1) / 7);
    return { day, week: `${thursday.getUTCFullYear()}-W${String(week).padStart(2, "0")}` };
}

function hash(text: string) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return h >>> 0;
}

export function pickMissions(
    pool: readonly MissionDef[],
    count: number,
    seed: string,
    exclude: readonly string[] = []
) {
    const open = pool.filter((m) => !exclude.includes(m.id));
    return [...open]
        .sort((a, b) => hash(`${seed}:${a.id}`) - hash(`${seed}:${b.id}`))
        .slice(0, count);
}
