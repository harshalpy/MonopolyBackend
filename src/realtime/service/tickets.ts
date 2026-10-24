import type { Player } from "@/modules/players/player";
import type { TicketRepository } from "@/realtime/repository/tickets";

export function createTicketService(deps: {
    tickets: Pick<TicketRepository, "issue" | "ttlSeconds">;
    publicWsUrl: string;
}) {
    return {
        async issue(player: Player) {
            const ticket = await deps.tickets.issue(player);
            return {
                ticket,
                url: `${deps.publicWsUrl}?ticket=${ticket}`,
                expiresInSeconds: deps.tickets.ttlSeconds,
            };
        },
    };
}

export type TicketService = ReturnType<typeof createTicketService>;
