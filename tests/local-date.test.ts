import { describe, expect, it } from "vitest";
import { dateInWords } from "@/lib/local-date";

describe("a date in words (same in the browser and on the server)", () => {
  it("spells Uzbek months and weekdays in both scripts", () => {
    expect(dateInWords("2026-12-15", "uz-Latn")).toBe("15-dekabr, seshanba");
    expect(dateInWords("2026-12-15", "uz-Cyrl")).toBe("15-декабр, сешанба");
    expect(dateInWords("2027-01-03", "uz-Latn")).toBe("3-yanvar, yakshanba");
  });
  it("uses Intl for Russian and English", () => {
    expect(dateInWords("2026-12-15", "ru")).toMatch(/15 декабря/);
    expect(dateInWords("2026-12-15", "en")).toMatch(/December 15/);
  });
});
