import { describe, expect, it } from "vitest";
import { amountText, courseTotal, doseAmount, slotOf, slotsOf, timesFor } from "@/lib/rx-schedule";

describe("intake times as the four times of the day", () => {
  it("puts clock times into morning / noon / evening / bedtime", () => {
    expect(slotOf("08:00")).toBe("morning");
    expect(slotOf("7:30")).toBe("morning");
    expect(slotOf("13:00")).toBe("noon");
    expect(slotOf("19:00")).toBe("evening");
    expect(slotOf("22:00")).toBe("bedtime");
    expect(slotOf("02:00")).toBe("bedtime");
    expect(slotOf("kechqurun")).toBeNull();
  });
  it("keeps the doctor's own times, in day order, one per slot", () => {
    expect(slotsOf("20:00, 08:00")).toEqual([
      { slot: "morning", time: "08:00" },
      { slot: "evening", time: "20:00" },
    ]);
    expect(timesFor(["bedtime", "morning"])).toBe("08:00, 22:00");
  });
});

describe("dose amount and the whole course", () => {
  it("reads tablet fractions, whole numbers and liquids", () => {
    expect(doseAmount("1/2 tabletka")).toEqual({ amount: 0.5, unit: "tabletka" });
    expect(doseAmount("1 1/2 tabletka")).toEqual({ amount: 1.5, unit: "tabletka" });
    expect(doseAmount("2")).toEqual({ amount: 2, unit: "" });
    expect(doseAmount("5 ml")).toEqual({ amount: 5, unit: "ml" });
    expect(doseAmount("yarim tabletka")?.amount).toBe(0.5);
    expect(doseAmount("ko'p")).toBeNull();
  });
  it("counts what to buy: ½ tablet twice a day for 14 days is 14 tablets", () => {
    expect(courseTotal("1/2 tabletka", 2, 14)).toEqual({ amount: "14", unit: "tabletka" });
    expect(courseTotal("1/4 tabletka", 1, 30)).toEqual({ amount: "7½", unit: "tabletka" });
    expect(courseTotal("5 ml", 3, 7)).toEqual({ amount: "105", unit: "ml" });
    expect(courseTotal("1 tabletka", 2, null)).toBeNull();
    expect(amountText(2.4)).toBe("2,4");
  });
});
