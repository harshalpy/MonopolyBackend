import { createApp } from "@/app";
import type { Server } from "node:http";
import { createDatabase } from "@/db/client";
import { createRedis } from "@/redis/client";
import { guardDatabaseRoles } from "@/db/guard";
import { startGateway } from "@/realtime/gateway";
import { createJsonStore } from "@/redis/json-store";
import { createRedisFanout } from "@/realtime/fanout";
import { createLogger, type Logger } from "@/lib/logger";
import { startTimerWorker } from "@/workers/timer.worker";
import { createResendMailer } from "@/modules/auth/mailer";
import { sessionPlayerLookup } from "@/modules/players/player";
import { createGameService } from "@/modules/game/service/game";
import { createJoinGuard } from "@/realtime/service/join-guard";
import { createRateLimitStore } from "@/redis/rate-limit-store";
import { createTicketService } from "@/realtime/service/tickets";
import { createRoomService } from "@/modules/rooms/service/rooms";
import { createStatsService } from "@/modules/stats/service/stats";
import { EnvValidationError, loadEnv, type Env } from "@/config/env";
import { createEmoteService } from "@/modules/emotes/service/emotes";
import { createDailyPuzzles } from "@/modules/puzzles/puzzles.daily";
import { createWalletService } from "@/modules/wallet/service/wallet";
import { createTicketRepository } from "@/realtime/repository/tickets";
import { createS3AvatarStore } from "@/modules/players/avatar-store-s3";
import { createPlayerService } from "@/modules/players/service/players";
import { createPuzzleService } from "@/modules/puzzles/service/puzzles";
import { createAuth, enabledSocialProviders } from "@/modules/auth/auth";
import { createMatchesService } from "@/modules/matches/service/matches";
import { createRewardsService } from "@/modules/rewards/service/rewards";
import { createStatsRepository } from "@/modules/stats/repository/stats";
import { createCoinQueue } from "@/modules/coin-tables/coin-tables.queue";
import { createEmoteCooldowns } from "@/modules/emotes/repository/emotes";
import { clientIpMode, describeClientIpMode } from "@/middleware/client-ip";
import { createProgressService } from "@/modules/progress/service/progress";
import { createWalletRepository } from "@/modules/wallet/repository/wallet";
import { createMatchesRepository } from "@/modules/matches/repository/matches";
import { createProfileRepository } from "@/modules/players/repository/players";
import { createRewardsRepository } from "@/modules/rewards/repository/rewards";
import { createProgressRepository } from "@/modules/progress/repository/progress";
import { createJoinFailureRepository } from "@/realtime/repository/join-failures";
import { createRatingRepository } from "@/modules/coin-tables/repository/coin-tables";
import { createConfigService, type ConfigService } from "@/modules/config/service/config";
import {
    createCoinTableService,
    type CoinTableService,
} from "@/modules/coin-tables/service/coin-tables";
import {
    createKickList,
    createRoomRepository,
    createPublicRoomIndex,
} from "@/modules/rooms/repository/rooms";
import {
    createTimerRepository,
    createMatchStateRepository,
    createMatchHistoryRepository,
} from "@/modules/game/repository/game";
import {
    createConfigRepository,
    type ConfigSubscription,
    type SharedConfigRepository,
} from "@/modules/config/repository/config";
import {
    createDailyRepository,
    createDailyPuzzleRepository,
    createPuzzleSessionRepository,
} from "@/modules/puzzles/repository/puzzles";

function readEnvOrExit(): Env {
    try {
        return loadEnv();
    } catch (error) {
        if (error instanceof EnvValidationError) {
            process.stderr.write(`${error.message}\n`);
            process.exit(1);
        }
        throw error;
    }
}

function closeServer(server: Server): Promise<void> {
    return new Promise((resolve, reject) => {
        server.close((error) => {
            if (error) reject(error);
            else resolve();
        });
        server.closeIdleConnections();
    });
}

function shareConfig(
    repository: SharedConfigRepository,
    config: ConfigService,
    logger: Logger
): Promise<ConfigSubscription | null> {
    const warn = (what: string) => (error: unknown) => {
        const message = error instanceof Error ? error.message : "unknown error";
        logger.warn({ err: { message } }, what);
        return null;
    };
    void repository.publish().catch(warn("Config snapshot not rebuilt at startup"));
    return repository
        .subscribe(() => {
            config.invalidate();
        })
        .catch(warn("Config reload channel unavailable; instances refresh every 15 s"));
}

function openDatabases(env: Env, logger: Logger) {
    const ssl = env.DATABASE_SSL;
    return {
        database: createDatabase(
            { url: env.DATABASE_URL, poolMax: env.DATABASE_POOL_MAX, ssl, name: "backend" },
            logger
        ),
        authDatabase: createDatabase(
            { url: env.AUTH_DATABASE_URL, poolMax: env.AUTH_DATABASE_POOL_MAX, ssl, name: "auth" },
            logger
        ),
    };
}

function avatarStore(env: Env) {
    return createS3AvatarStore({
        bucket: env.AVATAR_BUCKET,
        endpoint: env.AWS_ENDPOINT_URL_S3,
        region: env.AWS_REGION,
        accessKeyId: env.AWS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    });
}

async function main(): Promise<void> {
    const env = readEnvOrExit();
    const logger = createLogger(env);
    logger.info(
        { clientIp: describeClientIpMode(clientIpMode(env)) },
        "Rate limits and auth key on this client IP source"
    );
    const { database, authDatabase } = openDatabases(env, logger);
    await guardDatabaseRoles(
        [
            { name: "game", db: database.db },
            { name: "auth", db: authDatabase.db },
        ],
        { production: env.NODE_ENV === "production", logger }
    );
    const redis = createRedis(env, logger);
    const mailer = createResendMailer(env);
    const configRepository = createConfigRepository({
        db: database.db,
        redis: redis.client,
        logger,
    });
    const config = createConfigService({ repository: configRepository, logger });
    const configReload = shareConfig(configRepository, config, logger);
    let signOutSockets: (userId: string) => void = () => undefined;
    const auth = createAuth({
        env,
        db: authDatabase.db,
        redis: redis.client,
        mailer,
        logger,
        config,
        onSessionEnded: (userId) => {
            signOutSockets(userId);
        },
    });
    const store = createJsonStore(redis.client);
    const rooms = createRoomService({
        repository: createRoomRepository(store, createPublicRoomIndex(redis.client)),
        config,
        kicks: createKickList(redis.client),
    });
    const pubsub = createRedis(env, logger);
    const timers = createTimerRepository(redis.client);
    const tickets = createTicketRepository(redis.client);
    let broadcastRoom: (code: string) => Promise<void> = () => Promise.resolve();
    let coinTables: CoinTableService | null = null;
    const statsRepository = createStatsRepository(database.db);
    const progress = createProgressService({
        repo: createProgressRepository(database.db),
        stats: statsRepository,
        config,
        logger,
    });
    const game = createGameService({
        matches: createMatchStateRepository(store),
        timers,
        history: createMatchHistoryRepository(database.db),
        config,
        logger,
        onFinished: async (record, log) => {
            const room = await rooms.get(record.roomCode);
            if (room.coinTable) {
                await coinTables?.settle(record, room);
                await rooms.setStatus(record.roomCode, "finished", record.matchId);
            } else {
                await rooms.setStatus(record.roomCode, "lobby", record.matchId);
            }
            await broadcastRoom(record.roomCode);
            await progress.recordMatch(record, log, Boolean(room.coinTable));
        },
    });
    const wallet = createWalletRepository(database.db);
    const dailyPuzzles = createDailyPuzzles({
        repository: createDailyPuzzleRepository(redis.client),
        logger,
    });
    coinTables = createCoinTableService({
        queue: createCoinQueue(store, redis.client, async () => ({
            ticketTtlSeconds: await config.get("coinTables.ticketTtlSeconds"),
            pairWindowSeconds: await config.get("coinTables.pairWindowSeconds"),
        })),
        rooms,
        wallet,
        ratings: createRatingRepository(database.db),
        config,
        logger,
        startMatch: (room, matchId) => game.start(room, matchId),
    });
    const gateway = startGateway({
        rooms,
        game,
        emotes: createEmoteService({ cooldowns: createEmoteCooldowns(redis.client), config }),
        joinGuard: createJoinGuard({
            failures: createJoinFailureRepository(redis.client),
            config,
        }),
        tickets,
        logger,
        config,
        allowedOrigins: env.CORS_ORIGINS,
        host: env.HOST,
        port: env.WS_PORT,
        fanout: createRedisFanout({ publisher: redis.client, subscriber: pubsub.client, logger }),
    });
    broadcastRoom = gateway.broadcastRoom;
    signOutSockets = gateway.signOut;
    const worker = startTimerWorker({ timers, game, config, logger });
    let shuttingDown = false;
    const lookupPlayer = sessionPlayerLookup(auth);
    const app = createApp({
        env,
        logger,
        checkDatabase: async () => {
            await Promise.all([database.ping(), authDatabase.ping()]);
        },
        checkRedis: () => redis.ping(),
        checkGateway: () => gateway.ping(),
        handleAuthRequest: auth.handler,
        socialProviders: enabledSocialProviders(env),
        isShuttingDown: () => shuttingDown,
        game: {
            lookupPlayer,
            rooms,
            config,
            tickets: createTicketService({ tickets, publicWsUrl: env.PUBLIC_WS_URL }),
        },
        players: {
            lookupPlayer,
            players: createPlayerService({
                avatars: avatarStore(env),
                profiles: createProfileRepository(authDatabase.db),
            }),
        },
        stats: { lookupPlayer, stats: createStatsService({ repository: statsRepository }) },
        puzzles: {
            lookupPlayer,
            puzzles: createPuzzleService({
                sessions: createPuzzleSessionRepository(store),
                daily: createDailyRepository(database.db),
                dailyPuzzles,
                config,
                onDailySolved: (userId, day) => progress.recordDailySolve(userId, day),
            }),
        },
        wallet: { lookupPlayer, wallet: createWalletService({ wallet, config }) },
        progress: { lookupPlayer, progress },
        coinTables: { lookupPlayer, coinTables },
        rewards: {
            lookupPlayer,
            rewards: createRewardsService({
                repository: createRewardsRepository(database.db),
                wallet,
                config,
            }),
        },
        matches: {
            lookupPlayer,
            matches: createMatchesService({
                repository: createMatchesRepository(database.db),
                config,
            }),
        },
        rateLimit: {
            store: createRateLimitStore(redis.client),
            config,
            lookupPlayer,
            logger,
        },
    });
    const warmDaily = () =>
        dailyPuzzles.warm().catch((error: unknown) => {
            logger.warn({ err: { message: String(error) } }, "Daily Deal warm-up failed");
        });
    const server = app.listen(env.PORT, env.HOST, (error?: Error) => {
        if (error) {
            logger.fatal({ err: error }, "HTTP server failed to start");
            process.exit(1);
        }
        logger.info({ host: env.HOST, port: env.PORT }, "HTTP server listening");
        void warmDaily();
    });
    const warmer = setInterval(() => void warmDaily(), 60 * 60000);
    warmer.unref();

    async function shutdown(reason: string, exitCode = 0): Promise<void> {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info({ reason }, "Graceful shutdown started");
        const forceExit = setTimeout(() => {
            logger.error({ timeoutMs: env.SHUTDOWN_TIMEOUT_MS }, "Graceful shutdown timed out");
            process.exit(1);
        }, env.SHUTDOWN_TIMEOUT_MS);
        forceExit.unref();
        let finalExitCode = exitCode;
        try {
            clearInterval(warmer);
            await worker.stop();
            await gateway.stop();
            await closeServer(server);
            logger.info("HTTP server and WebSocket gateway closed");
            await Promise.all([database.close(), authDatabase.close()]);
            logger.info("PostgreSQL pools closed");
            (await configReload)?.close();
            pubsub.close();
            redis.close();
            logger.info("Redis connection closed");
            mailer.close();
        } catch (error) {
            logger.error({ err: error }, "Error during shutdown");
            finalExitCode = 1;
        }
        logger.flush();
        process.exit(finalExitCode);
    }

    process.once("SIGTERM", () => void shutdown("SIGTERM"));
    process.once("SIGINT", () => void shutdown("SIGINT"));
    process.on("unhandledRejection", (reason) => {
        logger.fatal({ err: reason }, "Unhandled promise rejection");
        void shutdown("unhandledRejection", 1);
    });
    process.on("uncaughtException", (error) => {
        logger.fatal({ err: error }, "Uncaught exception");
        void shutdown("uncaughtException", 1);
    });
}

main().catch((error: unknown) => {
    const reason = error instanceof Error ? error.message : "unknown error";
    process.stderr.write(`Backend did not start: ${reason}\n`);
    process.exit(1);
});
