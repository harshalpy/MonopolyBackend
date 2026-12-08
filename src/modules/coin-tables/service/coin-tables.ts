import { AppError } from "@/lib/errors";
import type { Logger } from "@/lib/logger";
import type { Room } from "@/modules/rooms/rooms.types";
import type { MatchRecord } from "@/modules/game/game.types";
import type { RoomService } from "@/modules/rooms/service/rooms";
import type { ConfigService } from "@/modules/config/service/config";
import { requireVerifiedEmail, type Player } from "@/modules/players/player";
import type { RatingRepository } from "@/modules/coin-tables/repository/coin-tables";
import type { PayoutPlan, WalletRepository } from "@/modules/wallet/repository/wallet";
import type { CoinQueue, QueueTicket, Waiting } from "@/modules/coin-tables/coin-tables.queue";
import { ratedSeats, nextRatings, balanceTeams } from "@/modules/coin-tables/coin-tables.rating";

interface Deps {
    queue: CoinQueue;
    rooms: RoomService;
    wallet: WalletRepository;
    ratings: RatingRepository;
    config: ConfigService;
    logger: Logger;
    startMatch: (room: Room, matchId: string) => Promise<unknown>;
    now?: () => number;
}

export interface QueueInput {
    tier: string;
    format: string;
}

const bucketOf = ({ tier, format }: QueueInput) => `${tier}:${format}`;

function eligibleSeats(record: MatchRecord) {
    return new Set(
        record.seats.filter((s) => s.playerId && !s.isBot && !s.away).map((s) => s.seat)
    );
}

export function payoutSeats(record: MatchRecord): number[] {
    const result = record.state.result;
    if (!result) return [];
    const eligible = eligibleSeats(record);
    const rank = (seat: number) => result.standings.findIndex((s) => s.seat === seat);
    const winners = result.winnerSeats.filter((seat) => eligible.has(seat));
    if (winners.length > 0) return winners.sort((a, b) => rank(a) - rank(b));
    const best = result.standings.find((s) => eligible.has(s.seat));
    return best ? [best.seat] : [];
}

export function splitPot(pot: number, winners: number) {
    if (winners <= 0) return [];
    const share = Math.floor(pot / winners);
    return Array.from({ length: winners }, (_, i) => share + (i === 0 ? pot - share * winners : 0));
}

const voidPlan = (userIds: string[], entry: number): PayoutPlan => ({
    credits: userIds.map((userId) => ({ userId, coins: entry, reason: "coinTable.void" })),
    shieldRefunds: [],
});

function payoutPlan(
    record: MatchRecord,
    stake: {
        entry: number;
        pot: number;
    }
): PayoutPlan {
    const humans = record.seats.flatMap((s) =>
        s.playerId && !s.isBot ? [{ seat: s.seat, userId: s.playerId, away: s.away }] : []
    );
    const winners = payoutSeats(record);
    if (winners.length === 0)
        return voidPlan(
            humans.map((h) => h.userId),
            stake.entry
        );
    const shares = splitPot(stake.pot, winners.length);
    const credits = winners.flatMap((seatNo, i) => {
        const userId = record.seats[seatNo]?.playerId;
        return userId ? [{ userId, coins: shares[i] ?? 0, reason: "coinTable.win" }] : [];
    });
    const shieldRefunds = humans
        .filter((h) => !winners.includes(h.seat) && !h.away)
        .map((h) => ({ userId: h.userId, coins: stake.entry }));
    return { credits, shieldRefunds };
}

export function createCoinTableService(deps: Deps) {
    const { queue, rooms, wallet, ratings, config, logger, now = Date.now } = deps;

    async function catalogue() {
        const [enabled, tiers, formats] = await Promise.all([
            config.get("coinTables.enabled"),
            config.get("coinTables.tiers"),
            config.get("coinTables.formats"),
        ]);
        return { enabled, tiers, formats };
    }

    async function pick(input: QueueInput) {
        const { enabled, tiers, formats } = await catalogue();
        if (!enabled)
            throw new AppError(409, "COIN_TABLES_OFF", "Coin tables are closed right now");
        const tier = tiers.find((t) => t.id === input.tier);
        const format = formats.find((f) => f.id === input.format);
        if (!tier || !format)
            throw new AppError(
                400,
                "VALIDATION_ERROR",
                "Pick a tier and a table size from the list"
            );
        return { tier, format };
    }

    async function returnToQueue(tickets: QueueTicket[]) {
        for (const ticket of tickets)
            await queue.enqueue(bucketOf(ticket), {
                playerId: ticket.playerId,
                joinedAt: ticket.joinedAt,
                rating: ticket.rating,
            });
    }

    async function claimRules() {
        const [window, pairCapPerHour] = await Promise.all([
            config.get("coinTables.ratingWindow"),
            config.get("coinTables.pairCapPerHour"),
        ]);
        return { now: now(), window, pairCapPerHour };
    }

    async function ticketsFor(claimed: Waiting[], input: QueueInput) {
        const tickets = await Promise.all(claimed.map((c) => queue.ticket(c.playerId)));
        return tickets.filter(
            (t): t is QueueTicket =>
                t !== null && t.roomCode === null && bucketOf(t) === bucketOf(input)
        );
    }

    async function seat(tickets: QueueTicket[], input: QueueInput) {
        const { tier, format } = await pick(input);
        const matchId = crypto.randomUUID();
        const short = await wallet.escrow(
            tickets.map((t) => ({ userId: t.playerId, coins: tier.entry })),
            matchId
        );
        if (short.length > 0) {
            for (const playerId of short) await queue.removeTicket(playerId);
            await returnToQueue(tickets.filter((t) => !short.includes(t.playerId)));
            return;
        }
        const stake = {
            tier: tier.id,
            format: format.id,
            entry: tier.entry,
            pot: tier.entry * tickets.length,
        };
        let roomCode: string;
        try {
            const seated = format.teams ? balanceTeams(tickets) : tickets;
            const players = seated.map((t) => ({ id: t.playerId, name: t.name, image: t.image }));
            const room = await rooms.createTable(
                players,
                { maxPlayers: format.players, timeLimit: format.timeLimit, teams: format.teams },
                stake
            );
            const playing = await rooms.setStatus(room.code, "playing", matchId);
            await deps.startMatch(playing, matchId);
            roomCode = room.code;
        } catch (error) {
            const ids = tickets.map((t) => t.playerId);
            await wallet.payout(matchId, voidPlan(ids, tier.entry));
            await returnToQueue(tickets);
            throw error;
        }
        const ids = tickets.map((t) => t.playerId);
        await queue.recordPairs(ids, matchId, now());
        for (const ticket of tickets) await queue.putTicket({ ...ticket, roomCode });
    }

    async function tryMatch(input: QueueInput) {
        const { format } = await pick(input);
        const claimed = await queue.claim(bucketOf(input), format.players, await claimRules());
        if (claimed.length === 0) return;
        const tickets = await ticketsFor(claimed, input);
        if (tickets.length < format.players) {
            await returnToQueue(tickets);
            return;
        }
        await seat(tickets, input);
    }

    async function status(player: Player) {
        const ticket = await queue.ticket(player.id);
        if (!ticket) return { status: "idle" as const };
        if (ticket.roomCode) {
            const room = await rooms.get(ticket.roomCode).catch(() => null);
            if (room?.status === "playing")
                return {
                    status: "matched" as const,
                    tier: ticket.tier,
                    format: ticket.format,
                    roomCode: ticket.roomCode,
                };
            await queue.removeTicket(player.id);
            return { status: "idle" as const };
        }
        await tryMatch(ticket).catch((error: unknown) => {
            logger.warn({ err: { message: String(error) } }, "Coin table match failed");
        });
        const after = await queue.ticket(player.id);
        if (after?.roomCode) return status(player);
        if (!after) return { status: "idle" as const };
        const { format } = await pick(after);
        return {
            status: "waiting" as const,
            tier: after.tier,
            format: after.format,
            joinedAt: after.joinedAt,
            waiting: await queue.size(bucketOf(after)),
            players: format.players,
        };
    }

    async function leave(player: Player) {
        const ticket = await queue.ticket(player.id);
        if (!ticket || ticket.roomCode) return status(player);
        await queue.dequeue(bucketOf(ticket), player.id);
        await queue.removeTicket(player.id);
        return { status: "idle" as const };
    }

    async function join(player: Player, input: QueueInput) {
        requireVerifiedEmail(player);
        const { tier } = await pick(input);
        const current = await status(player);
        if (current.status === "matched") return current;
        if (current.status === "waiting") await leave(player);
        const { coins } = await wallet.balance(player.id);
        if (coins < tier.entry)
            throw new AppError(
                409,
                "NOT_ENOUGH_COINS",
                `${tier.name} needs ${tier.entry.toLocaleString("en")} Coins; you have ${coins.toLocaleString("en")}`
            );
        const { initial } = await config.get("coinTables.rating");
        const rating = (await ratings.ratings([player.id], initial)).get(player.id) ?? initial;
        const joinedAt = now();
        await queue.putTicket({
            playerId: player.id,
            name: player.name,
            image: player.image,
            tier: input.tier,
            format: input.format,
            joinedAt,
            rating,
            roomCode: null,
        });
        await queue.enqueue(bucketOf(input), { playerId: player.id, joinedAt, rating });
        return status(player);
    }

    async function rate(record: MatchRecord) {
        const seats = ratedSeats(record);
        if (seats.length < 2) return;
        const { initial, kFactor } = await config.get("coinTables.rating");
        const input = { matchId: record.matchId, userIds: seats.map((s) => s.playerId), initial };
        await ratings.rate(input, (current) => nextRatings(seats, current, kFactor));
    }

    async function settle(record: MatchRecord, room: Room) {
        const stake = room.coinTable;
        if (!stake || !record.state.result) return;
        await wallet.payout(record.matchId, payoutPlan(record, stake));
        await rate(record).catch((error: unknown) => {
            logger.warn({ err: { message: String(error) } }, "Coin table rating failed");
        });
    }

    return { catalogue, status, join, leave, settle };
}

export type CoinTableService = ReturnType<typeof createCoinTableService>;
