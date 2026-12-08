import { z } from "zod";
import { OPS_CONFIG } from "./config.ops";
import { pageSize, RATE_LIMIT_CONFIG } from "./config.limits";
import { mission, achievement, DEFAULT_MISSIONS, DEFAULT_ACHIEVEMENTS } from "./config.progress";

const timeLimitId = z.enum(["10m", "15m", "untilWin"]);

const botLevel = z.enum(["easy", "normal", "shark"]);

const choice = <T extends z.ZodType>(item: T) =>
    z.object({ options: z.array(item).min(1), default: item });

export const CONFIG_REGISTRY = {
    "game.awayAfterIdleTurns": {
        schema: z.number().int().min(1).max(10),
        default: 2,
        description:
            "Turn timers in a row a seat can miss before it's marked Away and a bot plays for it",
    },
    "game.seatHoldSeconds": {
        schema: z.number().int().min(10).max(600),
        default: 90,
        description: "Seconds a disconnected player's seat is held before a bot plays for it",
    },
    "rooms.timeLimits": {
        schema: choice(timeLimitId),
        default: { options: ["10m", "15m", "untilWin"], default: "untilWin" } as const,
        description: "Match clock choices for a room",
    },
    "rooms.turnTimerSeconds": {
        schema: choice(z.number().int().min(10).max(300).nullable()),
        default: { options: [30, 60, 90, null], default: 60 },
        description: "Turn timer choices in seconds (null means off)",
    },
    "rooms.responseSeconds": {
        schema: choice(z.number().int().min(5).max(60)),
        default: { options: [25, 40], default: 25 },
        description: "Seconds to answer an action with a Veto, or to choose cards and pay",
    },
    "rooms.playerCounts": {
        schema: z.object({ min: z.number().int().min(2), max: z.number().int().max(6) }),
        default: { min: 2, max: 5 },
        description: "Smallest and largest room size",
    },
    "rooms.setsToWin": {
        schema: choice(z.number().int().min(1).max(6)),
        default: { options: [2, 3, 4], default: 3 },
        description:
            "Complete sets (different districts) needed to win, chosen per room together with rooms.cashToWin",
    },
    "rooms.cashToWin": {
        schema: choice(z.number().int().min(1).max(100)),
        default: { options: [10, 15, 20], default: 15 },
        description:
            "Mynt (M) needed in the bank to win, chosen per room together with rooms.setsToWin",
    },
    "rooms.botLevels": {
        schema: choice(botLevel),
        default: { options: ["easy", "normal", "shark"], default: "normal" } as const,
        description: "Bot difficulty choices when the host adds a bot",
    },
    "bots.thinkMs": {
        schema: z
            .object({
                min: z.number().int().min(0),
                max: z.number().int().max(15000),
            })
            .refine((v) => v.max >= v.min, { message: "max must be >= min" }),
        default: { min: 600, max: 1500 },
        description:
            "Random thinking delay before each bot move, in ms (picked uniformly in range)",
    },
    "daily.attempts": {
        schema: z.number().int().min(1).max(10),
        default: 3,
        description: "Attempts each player gets at the Daily Deal puzzle per UTC day",
    },
    "daily.firstDay": {
        schema: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        default: "2026-10-21",
        description: "UTC day of Daily Deal #1; later puzzles count up from it",
    },
    "daily.leaderboardSize": {
        schema: z.number().int().min(1).max(100),
        default: 5,
        description:
            "Rows on the Daily Deal leaderboard; players further down also see their own place",
    },
    "daily.rewards": {
        schema: z
            .object({
                attempts: z.array(z.number().int().min(0).max(100000)).min(1).max(10),
                speedBonus: z.number().int().min(0).max(100000),
                fullSpeedSeconds: z.number().int().min(0).max(3600),
                noSpeedSeconds: z.number().int().min(1).max(3600),
            })
            .refine((v) => v.noSpeedSeconds > v.fullSpeedSeconds, {
                message: "noSpeedSeconds must be > fullSpeedSeconds",
            }),
        default: {
            attempts: [3000, 2000, 1000],
            speedBonus: 1000,
            fullSpeedSeconds: 30,
            noSpeedSeconds: 300,
        },
        description:
            "Daily Deal Coins: base per attempt (1, 2, 3, …), plus a speed bonus paid in full at fullSpeedSeconds and shrinking to 0 at noSpeedSeconds",
    },
    "daily.streak": {
        schema: z
            .array(z.object({ coins: z.number().int().min(0).max(100000), shield: z.boolean() }))
            .min(1)
            .max(14),
        default: [
            { coins: 250, shield: false },
            { coins: 500, shield: false },
            { coins: 750, shield: true },
            { coins: 1000, shield: false },
            { coins: 1500, shield: false },
            { coins: 2000, shield: false },
            { coins: 5000, shield: true },
        ],
        description:
            "Daily Deal streak timeline: extra Coins (and a No-Coin-Loss Shield) for solving on consecutive days; repeats after the last day",
    },
    "coinTables.enabled": {
        schema: z.boolean(),
        default: true,
        description: "Coin tables matchmaking on or off (turn off per region where required)",
    },
    "coinTables.tiers": {
        schema: z
            .array(
                z.object({
                    id: z.string().regex(/^[a-z]+$/),
                    name: z.string().min(1),
                    entry: z.number().int().min(1).max(1000000),
                })
            )
            .min(1),
        default: [
            { id: "bronze", name: "Bronze", entry: 1000 },
            { id: "silver", name: "Silver", entry: 2000 },
            { id: "gold", name: "Gold", entry: 4000 },
            { id: "diamond", name: "Diamond", entry: 8000 },
        ],
        description: "Coin table tiers: the Coin entry every player pays into the pot",
    },
    "coinTables.formats": {
        schema: z
            .array(
                z.object({
                    id: z.string().regex(/^[a-z0-9-]+$/),
                    label: z.string().min(1),
                    players: z.number().int().min(2).max(6),
                    teams: z.boolean(),
                    timeLimit: timeLimitId,
                })
            )
            .min(1),
        default: [
            { id: "3x", label: "3x", players: 3, teams: false, timeLimit: "10m" },
            { id: "4x", label: "4x", players: 4, teams: false, timeLimit: "15m" },
            { id: "4x-teams", label: "4x Teams", players: 4, teams: true, timeLimit: "15m" },
            { id: "5x", label: "5x", players: 5, teams: false, timeLimit: "15m" },
        ],
        description:
            "Coin table sizes: players per table (the pot multiplier), teams, and time limit",
    },
    "coinTables.rating": {
        schema: z.object({
            initial: z.number().int().min(0).max(5000),
            kFactor: z.number().int().min(1).max(200),
        }),
        default: { initial: 1200, kFactor: 32 },
        description:
            "Coin table skill rating (Elo): a new player's rating, and K, the most one match can move it",
    },
    "coinTables.ratingWindow": {
        schema: z.object({
            points: z.number().int().min(0).max(5000),
            growthPerSecond: z.number().min(0).max(1000),
        }),
        default: { points: 150, growthPerSecond: 5 },
        description:
            "Matchmaking: two players can share a table when their ratings differ by at most points, widening by growthPerSecond for every second the longer-waiting one has queued",
    },
    "coinTables.pairCapPerHour": {
        schema: z.number().int().min(1).max(100),
        default: 3,
        description:
            "Times the same two players can be seated at a Coin table together in a rolling hour",
    },
    "progress.xp": {
        schema: z.object({
            finish: z.number().int().min(0),
            win: z.number().int().min(0),
            perSet: z.number().int().min(0),
            perSteal: z.number().int().min(0),
            perVeto: z.number().int().min(0),
            matchCap: z.number().int().min(1),
            dailyDeal: z.number().int().min(0),
        }),
        default: {
            finish: 50,
            win: 30,
            perSet: 5,
            perSteal: 10,
            perVeto: 10,
            matchCap: 150,
            dailyDeal: 25,
        },
        description:
            "XP per finished match (finishing, winning, each set, steal, and Veto; capped per match) and per Daily Deal solve",
    },
    "progress.levels": {
        schema: z.object({
            maxLevel: z.number().int().min(2).max(500),
            firstStepXp: z.number().int().min(1),
            stepGrowthXp: z.number().int().min(0),
            coinsPerLevel: z.number().int().min(0),
            milestones: z.array(
                z.object({ level: z.number().int().min(2), coins: z.number().int().min(0) })
            ),
        }),
        default: {
            maxLevel: 100,
            firstStepXp: 100,
            stepGrowthXp: 20,
            coinsPerLevel: 100,
            milestones: [
                { level: 5, coins: 1000 },
                { level: 10, coins: 2500 },
                { level: 25, coins: 5000 },
                { level: 50, coins: 10000 },
                { level: 100, coins: 25000 },
            ],
        },
        description:
            "Level road: XP from level n to n+1 is firstStepXp + stepGrowthXp × (n − 1); every level pays coinsPerLevel, milestones pay more",
    },
    "progress.achievements": {
        schema: z.array(achievement).min(1),
        default: DEFAULT_ACHIEVEMENTS,
        description:
            "Achievements: the counter each one reads, its bronze/silver/gold thresholds and Coin rewards",
    },
    "progress.missions": {
        schema: z.object({
            daily: z.array(mission).min(3),
            weekly: z.array(mission).min(1),
            dailySlots: z.number().int().min(1).max(5),
            weeklySlots: z.number().int().min(0).max(3),
        }),
        default: DEFAULT_MISSIONS,
        description:
            "Daily missions and weekly challenges: the pools players draw from and how many each gets",
    },
    "players.likesPerDay": {
        schema: z.number().int().min(0).max(50),
        default: 3,
        description: "Likes each player can give other players per UTC day",
    },
    "wallet.comeback": {
        schema: z.object({ below: z.number().int().min(0), coins: z.number().int().min(1) }),
        default: { below: 100, coins: 200 },
        description:
            "Comeback grant: Coins a player can claim once a day while their balance is under `below`",
    },
    "ranks.trophies": {
        schema: z.object({
            finish: z.number().int().min(0).max(100),
            win: z.number().int().min(0).max(200),
            coinTableWin: z.number().int().min(0).max(200),
            loss: z.number().int().min(-200).max(0),
        }),
        default: { finish: 5, win: 30, coinTableWin: 40, loss: -15 },
        description:
            "Trophies per finished match: finishing, plus a win (more at Coin tables) or a loss; never below your tier floor",
    },
    "ranks.tiers": {
        schema: z
            .array(
                z.object({
                    id: z.string().min(1).max(20),
                    name: z.string().min(1).max(30),
                    min: z.number().int().min(0),
                    coins: z.number().int().min(0).max(100000),
                })
            )
            .min(1)
            .max(12),
        default: [
            { id: "bronze", name: "Bronze", min: 0, coins: 0 },
            { id: "silver", name: "Silver", min: 400, coins: 1000 },
            { id: "gold", name: "Gold", min: 1000, coins: 2500 },
            { id: "diamond", name: "Diamond", min: 2000, coins: 5000 },
            { id: "legend", name: "Legend", min: 3500, coins: 10000 },
        ],
        description:
            "Rank tiers by trophy count, lowest first; reaching a tier pays its Coins once and it becomes your floor",
    },
    "rewards.dailyLogin": {
        schema: z.object({ coins: z.number().int().min(0).max(100000) }),
        default: { coins: 200 },
        description: "Coins a player can collect once per UTC day just for showing up",
    },
    "rewards.dailyMatches": {
        schema: z
            .array(
                z.object({
                    matches: z.number().int().min(1).max(100),
                    coins: z.number().int().min(1).max(100000),
                })
            )
            .min(1)
            .max(10),
        default: [
            { matches: 3, coins: 1000 },
            { matches: 5, coins: 3000 },
            { matches: 7, coins: 5000 },
            { matches: 10, coins: 10000 },
        ],
        description:
            "Coins for finishing this many matches in one UTC day; each milestone is collected once",
    },
    "app.minClientVersion": {
        schema: z.string().regex(/^\d+\.\d+\.\d+$/),
        default: "0.1.0",
        description:
            "Oldest Application version allowed to play; older apps show the update screen",
    },
    "app.featureFlags": {
        schema: z.record(z.string(), z.boolean()),
        default: { coinTables: false, quickMatch: false },
        description: "Feature switches returned by GET /app/status",
    },
    "matches.pageSize": {
        schema: pageSize,
        default: { default: 20, max: 50 },
        description: "Matches per page of GET /me/matches by default, and the most allowed",
    },
    ...RATE_LIMIT_CONFIG,
    ...OPS_CONFIG,
    "rooms.requireReady": {
        schema: z.boolean(),
        default: true,
        description:
            "Whether every human seat but the host must be ready before the host can start a room",
    },
    "rooms.kickBlockSeconds": {
        schema: z.number().int().min(60).max(86400),
        default: 21600,
        description: "Seconds a player the host removed from a room can't join that room again",
    },
    "emotes.options": {
        schema: z
            .array(z.string().regex(/^[a-z]{1,16}$/))
            .min(1)
            .max(24),
        default: ["gg", "nice", "oops", "wow", "thinking", "laugh"],
        description: "Emote ids players can send in a room (game.emote)",
    },
    "emotes.cooldownMs": {
        schema: z.number().int().min(0).max(60000),
        default: 3000,
        description: "Milliseconds a player waits between emotes in one room",
    },
    "chat.maxLength": {
        schema: z.number().int().min(40).max(500),
        default: 200,
        description: "Max characters for an in-room chat message",
    },
    "chat.cooldownMs": {
        schema: z.number().int().min(0).max(10000),
        default: 800,
        description: "Milliseconds a player waits between chat messages in one room",
    },
} as const;

export type ConfigKey = keyof typeof CONFIG_REGISTRY;

export type ConfigValue<K extends ConfigKey> = z.infer<(typeof CONFIG_REGISTRY)[K]["schema"]>;

export type TimeLimitId = z.infer<typeof timeLimitId>;

export type BotLevelId = z.infer<typeof botLevel>;
