import { describe, expect, test } from "bun:test";
import { validDisplayName, displayNameForNewAccount } from "@/modules/auth/display-name";

describe("displayNameForNewAccount", () => {
    test("tidies spaces and keeps names within 32 characters", () => {
        expect(displayNameForNewAccount("  Felix   Fox ")).toBe("Felix Fox");
        expect(displayNameForNewAccount("x".repeat(40))).toHaveLength(32);
    });
    test("falls back to Player when a provider sends no name", () => {
        expect(displayNameForNewAccount("")).toBe("Player");
        expect(displayNameForNewAccount(undefined)).toBe("Player");
    });
});
describe("validDisplayName", () => {
    test("accepts a tidied name", () => {
        expect(validDisplayName("  Rosa   Rook ")).toBe("Rosa Rook");
    });
    test.each([["   "], ["x".repeat(33)], [42]])("rejects %p", (name) => {
        const error = (() => {
            try {
                validDisplayName(name);
            } catch (caught: unknown) {
                return caught;
            }
            return undefined;
        })();
        expect(error).toMatchObject({ statusCode: 400, body: { code: "INVALID_DISPLAY_NAME" } });
    });
});
