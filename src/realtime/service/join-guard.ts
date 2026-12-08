import { AppError, type ErrorCode } from "@/lib/errors";
import type { ConfigService } from "@/modules/config/service/config";
import type { JoinFailureRepository } from "@/realtime/repository/join-failures";

const UNAVAILABLE = new Set<ErrorCode>([
    "ROOM_NOT_FOUND",
    "ROOM_FULL",
    "ROOM_STARTED",
    "ROOM_KICKED",
]);

const roomUnavailable = () =>
    new AppError(
        404,
        "ROOM_UNAVAILABLE",
        "That room isn't available. Check the code and try again."
    );

interface Deps {
    failures: JoinFailureRepository;
    config: Pick<ConfigService, "get">;
}

export function createJoinGuard({ failures, config }: Deps) {
    return {
        async join<T>(playerId: string, attempt: () => Promise<T>): Promise<T> {
            const [failed, limit] = await Promise.all([
                failures.count(playerId),
                config.get("realtime.failedJoinsPerMinute"),
            ]);
            if (failed >= limit)
                throw new AppError(429, "RATE_LIMITED", "Too many room codes tried; wait a minute");
            try {
                return await attempt();
            } catch (error) {
                if (!(error instanceof AppError) || !UNAVAILABLE.has(error.code)) throw error;
                await failures.record(playerId);
                throw roomUnavailable();
            }
        },
    };
}

export type JoinGuard = ReturnType<typeof createJoinGuard>;
