import { AppError } from "@/lib/errors";
import { lobbyOptions } from "./rooms.lobby";
import type { ConfigService } from "@/modules/config/service/config";
import type { RoomOptions, RoomSettings, RoomSettingsInput } from "./rooms.types";

export function requireChoice<T>(value: T, options: readonly T[], field: string) {
    if (!options.includes(value))
        throw new AppError(400, "VALIDATION_ERROR", `${field} must be one of the room options`);
}

function mergeSettings(
    input: RoomSettingsInput,
    base: RoomSettings | undefined,
    opts: RoomOptions
): RoomSettings {
    const pick = <K extends keyof RoomSettings>(key: K, fallback: RoomSettings[K]) =>
        input[key] !== undefined ? (input[key] as RoomSettings[K]) : (base?.[key] ?? fallback);
    return {
        maxPlayers: pick("maxPlayers", opts.playerCounts.max),
        timeLimit: pick("timeLimit", opts.timeLimits.default),
        turnSeconds: pick("turnSeconds", opts.turnTimerSeconds.default),
        responseSeconds: pick("responseSeconds", opts.responseSeconds.default),
        teams: pick("teams", false),
        setsToWin: pick("setsToWin", opts.setsToWin.default),
        cashToWin: pick("cashToWin", opts.cashToWin.default),
        visibility: pick("visibility", "private"),
    };
}

export function createRoomSettings(config: ConfigService) {
    async function options(): Promise<RoomOptions> {
        const [
            timeLimits,
            turnTimerSeconds,
            responseSeconds,
            playerCounts,
            setsToWin,
            cashToWin,
            botLevels,
            lobby,
        ] = await Promise.all([
            config.get("rooms.timeLimits"),
            config.get("rooms.turnTimerSeconds"),
            config.get("rooms.responseSeconds"),
            config.get("rooms.playerCounts"),
            config.get("rooms.setsToWin"),
            config.get("rooms.cashToWin"),
            config.get("rooms.botLevels"),
            lobbyOptions(config),
        ]);
        return {
            timeLimits,
            turnTimerSeconds,
            responseSeconds,
            playerCounts,
            setsToWin,
            cashToWin,
            botLevels,
            ...lobby,
        };
    }

    async function validSettings(
        input: RoomSettingsInput,
        base?: RoomSettings
    ): Promise<RoomSettings> {
        const opts = await options();
        const settings = mergeSettings(input, base, opts);
        if (
            settings.maxPlayers < opts.playerCounts.min ||
            settings.maxPlayers > opts.playerCounts.max
        ) {
            throw new AppError(
                400,
                "VALIDATION_ERROR",
                `Rooms hold ${opts.playerCounts.min} to ${opts.playerCounts.max} players`
            );
        }
        requireChoice(settings.timeLimit, opts.timeLimits.options, "timeLimit");
        requireChoice(settings.turnSeconds, opts.turnTimerSeconds.options, "turnSeconds");
        requireChoice(settings.responseSeconds, opts.responseSeconds.options, "responseSeconds");
        requireChoice(settings.setsToWin, opts.setsToWin.options, "setsToWin");
        requireChoice(settings.cashToWin, opts.cashToWin.options, "cashToWin");
        if (settings.teams && settings.maxPlayers !== 4) {
            throw new AppError(400, "VALIDATION_ERROR", "Teams 2v2 needs a 4-player room");
        }
        return settings;
    }

    return { options, validSettings };
}
