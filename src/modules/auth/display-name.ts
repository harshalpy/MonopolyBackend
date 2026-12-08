import { APIError } from "better-auth/api";

const DISPLAY_NAME_MAX_LENGTH = 32;

const collapse = (name: unknown) =>
    typeof name === "string" ? name.trim().replace(/\s+/g, " ") : "";

export function displayNameForNewAccount(name: unknown): string {
    return collapse(name).slice(0, DISPLAY_NAME_MAX_LENGTH) || "Player";
}

export function validDisplayName(name: unknown): string {
    const cleaned = collapse(name);
    if (cleaned.length === 0 || cleaned.length > DISPLAY_NAME_MAX_LENGTH) {
        throw new APIError("BAD_REQUEST", {
            code: "INVALID_DISPLAY_NAME",
            message: `Display names are 1 to ${DISPLAY_NAME_MAX_LENGTH} characters.`,
        });
    }
    return cleaned;
}
