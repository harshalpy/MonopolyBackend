import { AppError } from "@/lib/errors";
import type { Player } from "@/modules/players/player";
import type { ProfileRepository } from "@/modules/players/repository/players";
import type { AvatarContentType, AvatarStore } from "@/modules/players/avatar-store";

interface Deps {
    avatars: AvatarStore;
    profiles: ProfileRepository;
}

export function createPlayerService({ avatars, profiles }: Deps) {
    return {
        beginAvatarUpload(player: Pick<Player, "id">, contentType: AvatarContentType) {
            return avatars.beginUpload(player.id, contentType);
        },
        putAvatarUpload(
            player: Pick<Player, "id">,
            key: string,
            bytes: Buffer,
            contentType: AvatarContentType
        ) {
            if (!avatars.putUpload) {
                throw new AppError(
                    400,
                    "VALIDATION_ERROR",
                    "Use the presigned upload URL from POST /me/avatar/upload."
                );
            }
            return avatars.putUpload(player.id, key, bytes, contentType);
        },
        async completeAvatarUpload(player: Pick<Player, "id">, key: string) {
            const image = await avatars.completeUpload(player.id, key);
            await profiles.setImage(player.id, image);
            return image;
        },
        async removeAvatar(player: Pick<Player, "id">) {
            await profiles.setImage(player.id, null);
            await avatars.remove(player.id);
        },
        async avatar(fileName: string, version: string | undefined) {
            const avatar = await avatars.read(fileName);
            return avatar ? { ...avatar, current: version === avatar.version } : null;
        },
        usesLocalUpload() {
            return typeof avatars.putUpload === "function";
        },
    };
}

export type PlayerService = ReturnType<typeof createPlayerService>;
