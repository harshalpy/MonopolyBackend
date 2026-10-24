import { AppError } from "@/lib/errors";
import type { Response, RequestHandler } from "express";
import type { Player, PlayerLookup } from "@/modules/players/player";

export function requirePlayer(lookup: PlayerLookup): RequestHandler {
    return async (req, res, next) => {
        const player = await lookup(req.headers);
        if (!player) throw AppError.unauthorized();
        res.locals.player = player;
        next();
    };
}

export function currentPlayer(res: Response): Player {
    const player = res.locals.player as Player | undefined;
    if (!player) throw AppError.unauthorized();
    return player;
}
