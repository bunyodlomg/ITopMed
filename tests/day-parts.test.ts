import { describe, expect, it } from "vitest";
import { groupByDayPart } from "@/lib/day-parts";

describe("groupByDayPart", () => {
  it("splits on the clinic's clock, not UTC, at 12:00 and 17:00", () => {
    // Tashkent = UTC+5: 09:00, 11:40, 12:00, 16:40, 17:00
    const s = ["2026-12-14T04:00:00.000Z", "2026-12-14T06:40:00.000Z", "2026-12-14T07:00:00.000Z", "2026-12-14T11:40:00.000Z", "2026-12-14T12:00:00.000Z"];
    expect(groupByDayPart(s, "Asia/Tashkent")).toEqual([
      { part: "morning", slots: [s[0], s[1]] },
      { part: "afternoon", slots: [s[2], s[3]] },
      { part: "evening", slots: [s[4]] },
    ]);
  });

  it("leaves empty parts out", () => {
    expect(groupByDayPart(["2026-12-14T04:00:00.000Z"], "Asia/Tashkent").map((g) => g.part)).toEqual(["morning"]);
    expect(groupByDayPart([], "Asia/Tashkent")).toEqual([]);
  });
});
