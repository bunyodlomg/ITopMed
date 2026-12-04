import { describe, expect, it } from "vitest";
import { daySchedule, nextDose } from "@/lib/rx-schedule";
import { flag, vitalSeries } from "@/lib/vital-trends";

const at = (s: string) => new Date(`2026-11-0${s}Z`);
const v = (kind: string, value: number, when: string) => ({ kind, value, measuredAt: at(when) });

describe("vitalSeries", () => {
  it("pairs blood pressure readings, keeps time order and derives BMI from the last height", () => {
    const s = vitalSeries([
      v("SYSTOLIC_BP", 150, "2T09:00:00"),
      v("DIASTOLIC_BP", 95, "2T09:00:20"),
      v("SYSTOLIC_BP", 130, "1T09:00:00"),
      v("DIASTOLIC_BP", 85, "1T09:00:00"),
      v("HEIGHT", 170, "1T09:00:00"),
      v("WEIGHT", 86.7, "1T09:01:00"),
    ]);
    expect(s.get("BP")).toEqual([
      { at: at("1T09:00:00"), v: 130, v2: 85 },
      { at: at("2T09:00:00"), v: 150, v2: 95 },
    ]);
    expect(s.get("BMI")![0]!.v).toBeCloseTo(30, 0);
    expect(s.has("HEIGHT" as never)).toBe(false);
  });

  it("flags values outside the usual adult range only", () => {
    expect(flag("BP", { at: new Date(), v: 142, v2: 80 })).toBe("high");
    expect(flag("BP", { at: new Date(), v: 120, v2: 80 })).toBeNull();
    expect(flag("SPO2", { at: new Date(), v: 92 })).toBe("low");
    expect(flag("WEIGHT", { at: new Date(), v: 140 })).toBeNull();
  });
});

describe("nextDose", () => {
  const meds = [
    { id: "a", times: "08:00, 20:00" },
    { id: "b", times: "8:30,13:00" },
    { id: "c", times: null },
  ];
  it("finds the first intake after now across medicines", () => {
    expect(nextDose(meds, "08:10")).toEqual({ time: "08:30", med: meds[1], tomorrow: false });
    expect(nextDose(meds, "13:00")).toEqual({ time: "20:00", med: meds[0], tomorrow: false });
  });
  it("moves to tomorrow's first dose when the day's doses are done", () => {
    expect(nextDose(meds, "21:00")).toEqual({ time: "08:00", med: meds[0], tomorrow: true });
    expect(nextDose([{ times: null }], "09:00")).toBeNull();
  });
  it("lists the day's plan by clock time", () => {
    expect(daySchedule(meds).map((s) => [s.time, s.meds.map((m) => (m as { id: string }).id)])).toEqual([
      ["08:00", ["a"]],
      ["08:30", ["b"]],
      ["13:00", ["b"]],
      ["20:00", ["a"]],
    ]);
  });
});
