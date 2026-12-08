import express, { Router } from "express";
import { gameRouter, type GameHttpDependencies } from "@/modules/game/router/game";
import { authRouter, type AuthRouterDependencies } from "@/modules/auth/router/auth";
import { roomsRouter, type RoomsHttpDependencies } from "@/modules/rooms/router/rooms";
import { statsRouter, type StatsHttpDependencies } from "@/modules/stats/router/stats";
import { walletRouter, type WalletHttpDependencies } from "@/modules/wallet/router/wallet";
import { matchesRouter, type MatchesHttpDependencies } from "@/modules/matches/router/matches";
import { playersRouter, type PlayersHttpDependencies } from "@/modules/players/router/players";
import { puzzlesRouter, type PuzzlesHttpDependencies } from "@/modules/puzzles/router/puzzles";
import { rewardsRouter, type RewardsHttpDependencies } from "@/modules/rewards/router/rewards";
import { bootstrapRouter, type BootstrapHttpDependencies } from "@/modules/me/router/bootstrap";
import { progressRouter, type ProgressHttpDependencies } from "@/modules/progress/router/progress";
import {
    coinTablesRouter,
    type CoinTablesHttpDependencies,
} from "@/modules/coin-tables/router/coin-tables";

export type V1Dependencies = AuthRouterDependencies & {
    game?: GameHttpDependencies & RoomsHttpDependencies;
    players?: PlayersHttpDependencies;
    stats?: StatsHttpDependencies;
    puzzles?: PuzzlesHttpDependencies;
    wallet?: WalletHttpDependencies;
    coinTables?: CoinTablesHttpDependencies;
    progress?: ProgressHttpDependencies;
    rewards?: RewardsHttpDependencies;
    matches?: MatchesHttpDependencies;
    bootstrap?: BootstrapHttpDependencies;
};

function featureRouters(deps: V1Dependencies): Router[] {
    const routers: Router[] = [];
    if (deps.game) routers.push(gameRouter(deps.game), roomsRouter(deps.game));
    if (deps.players) routers.push(playersRouter(deps.players));
    if (deps.stats) routers.push(statsRouter(deps.stats));
    if (deps.puzzles) routers.push(puzzlesRouter(deps.puzzles));
    if (deps.wallet) routers.push(walletRouter(deps.wallet));
    if (deps.coinTables) routers.push(coinTablesRouter(deps.coinTables));
    if (deps.progress) routers.push(progressRouter(deps.progress));
    if (deps.rewards) routers.push(rewardsRouter(deps.rewards));
    if (deps.matches) routers.push(matchesRouter(deps.matches));
    if (deps.bootstrap) routers.push(bootstrapRouter(deps.bootstrap));
    return routers;
}

export function v1Router(deps: V1Dependencies): Router {
    const router = Router();
    router.use(authRouter(deps));

    const features = featureRouters(deps);

    if (features.length > 0) {
        const api = Router();
        api.use(express.json({ limit: "480kb" }));
        api.use(...features);
        router.use("/api/v1", api);
    }
    return router;
}
