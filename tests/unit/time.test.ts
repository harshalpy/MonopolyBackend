import { describe, expect, test } from "bun:test";
import { DAY_MS, dayOf, startOfUtcDay, nextUtcMidnight } from "@/lib/time";

describe("UTC day helpers", () => {
    const lateEvening = Date.parse("2026-10-21T23:59:59.999Z");
    test("name the UTC day and find its start and the next midnight", () => {
        expect(dayOf(lateEvening)).toBe("2026-10-21");
        expect(dayOf(new Date(lateEvening + 1))).toBe("2026-10-22");
        expect(startOfUtcDay(lateEvening)).toBe(Date.parse("2026-10-21T00:00:00Z"));
        expect(nextUtcMidnight(lateEvening)).toBe("2026-10-22T00:00:00.000Z");
        expect(DAY_MS).toBe(24 * 60 * 60 * 1000);
    });
});
