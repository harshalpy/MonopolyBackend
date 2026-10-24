import type { StatsRepository } from "@/modules/stats/repository/stats";

export function createStatsService({ repository }: { repository: StatsRepository }) {
    return {
        forPlayer: (userId: string) => repository.forPlayer(userId, userId),
    };
}

export type StatsService = ReturnType<typeof createStatsService>;
