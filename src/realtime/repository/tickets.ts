import type { RedisClient } from "bun";
import { withTimeout } from "@/lib/with-timeout";
import type { Player } from "@/modules/players/player";

const TICKET_SECONDS = 30;

export interface TicketRepository {
    issue: (player: Player) => Promise<string>;
    redeem: (ticket: string) => Promise<Player | null>;
    ttlSeconds: number;
}

export function createTicketRepository(client: RedisClient): TicketRepository {
    const ready = async () => {
        if (!client.connected) await client.connect();
    };
    return {
        ttlSeconds: TICKET_SECONDS,
        async issue(player) {
            await ready();
            const ticket = crypto.randomUUID();
            await withTimeout(
                client.set(`ticket:${ticket}`, JSON.stringify(player), "EX", TICKET_SECONDS),
                2000,
                "Ticket issue"
            );
            return ticket;
        },
        async redeem(ticket) {
            if (!/^[0-9a-f-]{36}$/.test(ticket)) return null;
            await ready();
            const raw: unknown = await withTimeout(
                client.send("GETDEL", [`ticket:${ticket}`]),
                2000,
                "Ticket redeem"
            );
            return typeof raw === "string" ? (JSON.parse(raw) as Player) : null;
        },
    };
}
