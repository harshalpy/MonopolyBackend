import { z } from "zod";
import { AppError } from "@/lib/errors";
import { filterEvents, type EngineEvent } from "@/engine";
import type { ConfigService } from "@/modules/config/service/config";
import type { MatchCursor, MatchesRepository } from "@/modules/matches/repository/matches";
import {
    teamSeats,
    summaryOf,
    detailOf,
    type MatchDetail,
    type MatchSummary,
} from "@/modules/matches/matches.view";

const CURSOR = /^(\d{1,15})\.([0-9a-f-]{36})$/;

const matchId = z.uuid();

interface MatchPage {
    matches: MatchSummary[];
    nextBefore: string | null;
}

interface ReplayEvent {
    seq: number;
    at: string;
    event: EngineEvent;
}

export interface MatchesService {
    list: (
        userId: string,
        query: {
            limit?: number | undefined;
            before?: string | undefined;
        }
    ) => Promise<MatchPage>;
    detail: (userId: string, id: string) => Promise<MatchDetail>;
    events: (userId: string, id: string) => Promise<ReplayEvent[]>;
}

interface Deps {
    repository: MatchesRepository;
    config: ConfigService;
}

const encodeCursor = (endedAt: string, id: string) => `${Date.parse(endedAt)}.${id}`;

function decodeCursor(cursor: string | undefined): MatchCursor | null {
    if (cursor === undefined) return null;
    const [, ms, id] = CURSOR.exec(cursor) ?? [];
    if (!ms || !id || !matchId.safeParse(id).success) {
        throw new AppError(400, "VALIDATION_ERROR", "before: isn't a cursor from nextBefore");
    }
    return { endedAt: new Date(Number(ms)), id };
}

export function createMatchesService({ repository, config }: Deps): MatchesService {
    async function findMine(userId: string, id: string) {
        const row = matchId.safeParse(id).success ? await repository.find(id, userId) : null;
        if (!row) throw AppError.notFound("Match not found");
        return row;
    }

    return {
        async list(userId, query) {
            const size = await config.get("matches.pageSize");
            const limit = Math.min(query.limit ?? size.default, size.max);
            const rows = await repository.page(userId, limit + 1, decodeCursor(query.before));
            const matches = rows.slice(0, limit).map((row) => summaryOf(row, userId));
            const last = matches.at(-1);
            return {
                matches,
                nextBefore:
                    rows.length > limit && last ? encodeCursor(last.finishedAt, last.id) : null,
            };
        },
        async detail(userId, id) {
            return detailOf(await findMine(userId, id), userId);
        },
        async events(userId, id) {
            const match = await findMine(userId, id);
            const { you, teams } = detailOf(match, userId);
            const rows = await repository.events(match.id, userId);
            const events = rows.map((row) => row.payload as EngineEvent);
            const visible = filterEvents(events, you.seat, teamSeats(teams, match.players.length));
            return rows.flatMap((row, i) => {
                const event = visible[i];
                return event ? [{ seq: row.seq, at: row.at.toISOString(), event }] : [];
            });
        },
    };
}
