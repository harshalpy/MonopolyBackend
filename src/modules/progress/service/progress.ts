import { AppError } from "@/lib/errors";
import type { Logger } from "@/lib/logger";
import { nextUtcMidnight } from "@/lib/time";
import type { Player } from "@/modules/players/player";
import type { ConfigService } from "@/modules/config/service/config";
import type { StatsRepository } from "@/modules/stats/repository/stats";
import type { MatchRecord, LoggedEvent } from "@/modules/game/game.types";
import { rankOf, matchTrophies } from "@/modules/progress/progress.ranks";
import type { ProgressRepository, ProgressRules } from "@/modules/progress/repository/progress";
import {
    stepXp,
    matchXp,
    levelFor,
    periodsOf,
    levelCoins,
    tiersReached,
    matchIncrements,
} from "@/modules/progress/progress.rules";

interface Deps {
    repo: ProgressRepository;
    stats: StatsRepository;
    config: ConfigService;
    logger: Logger;
    now?: () => number;
}

const ROAD_AHEAD = 12;

export function createProgressService({ repo, stats, config, logger, now = Date.now }: Deps) {
    async function rules(): Promise<ProgressRules> {
        const [levels, achievements, missions] = await Promise.all([
            config.get("progress.levels"),
            config.get("progress.achievements"),
            config.get("progress.missions"),
        ]);
        return { levels, achievements, missions };
    }

    async function recordMatch(record: MatchRecord, log: LoggedEvent[], coinTable: boolean) {
        const [xpRules, progressRules, trophyRules, tiers] = await Promise.all([
            config.get("progress.xp"),
            rules(),
            config.get("ranks.trophies"),
            config.get("ranks.tiers"),
        ]);
        const periods = periodsOf(now());
        for (const seat of record.seats) {
            if (!seat.playerId || seat.isBot || seat.away) continue;
            const increments = matchIncrements(record, log, seat.seat, coinTable);
            await repo
                .apply({
                    userId: seat.playerId,
                    reference: `match:${record.matchId}`,
                    xp: matchXp(xpRules, increments),
                    increments,
                    periods,
                    rules: progressRules,
                    trophies: {
                        delta: matchTrophies(trophyRules, (increments.wins ?? 0) > 0, coinTable),
                        tiers,
                    },
                })
                .catch((error: unknown) => {
                    logger.error(
                        { err: { message: String(error) }, matchId: record.matchId },
                        "Progress failed"
                    );
                });
        }
    }

    async function recordDailySolve(userId: string, day: string) {
        const [xpRules, progressRules] = await Promise.all([config.get("progress.xp"), rules()]);
        return repo.apply({
            userId,
            reference: `daily:${day}`,
            xp: xpRules.dailyDeal,
            increments: { dailySolves: 1 },
            periods: periodsOf(now()),
            rules: progressRules,
        });
    }

    async function achievementsOf(userId: string, viewerId: string | null) {
        const [{ achievements }, overview] = await Promise.all([
            rules(),
            repo.overview(userId, viewerId),
        ]);
        const earned = new Map<string, number>();
        for (const a of overview.awarded) earned.set(a.id, Math.max(a.tier, earned.get(a.id) ?? 0));
        const list = achievements.map((def) => {
            const value = overview.counters[def.counter] ?? 0;
            const tier = Math.max(earned.get(def.id) ?? 0, tiersReached(def, value));
            const secret = def.hidden && tier === 0;
            const goal = def.tiers[Math.min(tier, 2)];
            return {
                id: def.id,
                group: def.group,
                name: secret ? "Hidden achievement" : def.name,
                description: secret
                    ? "Keep playing to discover it."
                    : def.description.replace("{n}", String(goal)),
                value: secret ? 0 : value,
                tier,
                tiers: def.tiers,
                coins: def.coins,
                hidden: secret,
            };
        });
        return { list, overview };
    }

    async function progress(player: Player) {
        const [{ levels }, { list, overview }, tiers, maxPins] = await Promise.all([
            rules(),
            achievementsOf(player.id, player.id),
            config.get("ranks.tiers"),
            config.get("progress.maxPins"),
        ]);
        const level = levelFor(levels, overview.xp);
        const road = Array.from({ length: ROAD_AHEAD }, (_, i) => level.level + 1 + i)
            .filter((l) => l <= levels.maxLevel)
            .map((l) => ({
                level: l,
                coins: levelCoins(levels, l),
                milestone: levels.milestones.some((m) => m.level === l),
            }));
        return {
            ...level,
            step: level.next === null ? null : stepXp(levels, level.level),
            maxLevel: levels.maxLevel,
            road,
            achievements: list,
            pinned: overview.pinned,
            maxPins,
            rank: rankOf(tiers, overview.trophies, overview.bestTrophies),
        };
    }

    async function setPins(player: Player, ids: string[]) {
        const [{ list }, maxPins] = await Promise.all([
            achievementsOf(player.id, player.id),
            config.get("progress.maxPins"),
        ]);
        const earned = new Set(list.filter((a) => a.tier > 0).map((a) => a.id));
        const pins = [...new Set(ids)];
        if (pins.length > maxPins || pins.some((id) => !earned.has(id)))
            throw new AppError(
                400,
                "VALIDATION_ERROR",
                `Pin up to ${maxPins} achievements you've earned`
            );
        await repo.setPins(player.id, pins);
        return pins;
    }

    async function missions(player: Player) {
        const at = now();
        const periods = periodsOf(at);
        const progressRules = await rules();
        const rows = await repo.missions(player.id, periods, progressRules);
        const defs = new Map(
            [...progressRules.missions.daily, ...progressRules.missions.weekly].map((m) => [
                m.id,
                m,
            ])
        );
        const shape = (row: (typeof rows)[number]) => ({
            period: row.period,
            slot: row.slot,
            id: row.missionId,
            title: defs.get(row.missionId)?.title ?? row.missionId,
            progress: row.progress,
            target: row.target,
            coins: row.coins,
            completed: row.completedAt !== null,
            claimed: row.claimedAt !== null,
        });
        const daily = rows.filter((r) => r.period === periods.day);
        return {
            daily: daily.map(shape),
            weekly: rows.filter((r) => r.period === periods.week).map(shape),
            rerollAvailable: !daily.some((r) => r.rerolled),
            resetsAt: nextUtcMidnight(at),
        };
    }

    async function claim(player: Player, period: string, slot: number) {
        const coins = await repo.claim(player.id, period, slot);
        if (coins === null)
            throw AppError.conflict("Finish the mission first, or it's already claimed");
        return { coins, missions: await missions(player) };
    }

    async function reroll(player: Player, slot: number) {
        const { day } = periodsOf(now());
        const { missions: pools } = await rules();
        if (!(await repo.reroll(player.id, day, slot, pools.daily)))
            throw AppError.conflict("You've used today's re-roll, or that mission is done");
        return missions(player);
    }

    async function profile(userId: string) {
        const player = await repo.player(userId, null);
        if (!player) throw AppError.notFound("There's no player with that id");
        const [{ levels }, { list, overview }, record, tiers] = await Promise.all([
            rules(),
            achievementsOf(userId, null),
            stats.forPlayer(userId, null),
            config.get("ranks.tiers"),
        ]);
        const favourite = Object.entries(overview.counters)
            .filter(([key]) => key.startsWith("district:"))
            .sort((a, b) => b[1] - a[1])[0];
        return {
            player,
            level: levelFor(levels, overview.xp).level,
            xp: overview.xp,
            matches: record.matches,
            wins: record.wins,
            bestStreak: record.bestStreak,
            biggestPot: overview.biggestPot,
            favouriteDistrict: favourite ? favourite[0].slice("district:".length) : null,
            likes: overview.likes,
            medals: overview.pinned
                .map((id) => list.find((a) => a.id === id && a.tier > 0))
                .filter((a) => a !== undefined)
                .map((a) => ({ id: a.id, name: a.name, tier: a.tier, group: a.group })),
            achievementsEarned: list.reduce((sum, a) => sum + a.tier, 0),
            rank: rankOf(tiers, overview.trophies, overview.bestTrophies),
        };
    }

    async function like(from: Player, toUserId: string) {
        if (from.id === toUserId)
            throw new AppError(400, "VALIDATION_ERROR", "You can't like yourself");
        if (!(await repo.player(toUserId, from.id)))
            throw AppError.notFound("There's no player with that id");
        const { day } = periodsOf(now());
        const perDay = await config.get("players.likesPerDay");
        const outcome = await repo.like(from.id, toUserId, day, perDay);
        if (outcome === "LIMIT") throw AppError.conflict(`You can give ${perDay} likes a day`);
        if (outcome === "LIKED") {
            const progressRules = await rules();
            await repo.apply({
                userId: toUserId,
                reference: `like:${from.id}:${day}`,
                xp: 0,
                increments: { likes: 1 },
                periods: periodsOf(now()),
                rules: progressRules,
            });
        }
        return likes(from);
    }

    async function likes(player: Player) {
        const { day } = periodsOf(now());
        const [given, perDay] = await Promise.all([
            repo.likesGiven(player.id, day),
            config.get("players.likesPerDay"),
        ]);
        return { given, remaining: Math.max(0, perDay - given.length) };
    }

    return {
        recordMatch,
        recordDailySolve,
        progress,
        setPins,
        missions,
        claim,
        reroll,
        profile,
        like,
        likes,
    };
}

export type ProgressService = ReturnType<typeof createProgressService>;
