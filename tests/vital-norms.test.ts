import { describe, expect, it } from "vitest";
import { bmiLevel, bmiOf, bpLevel, glucoseLevel, pulseLevel, spo2Level, tempLevel, vitalRows, waistLevel } from "@/lib/vital-norms";
import { examinationWithVitals, latestVitals, nextVisitView, type Tr } from "@/server/papers/visit-values";

const t: Tr = (key, v) => (v ? `${key}:${JSON.stringify(v)}` : key);

describe("measurements against the usual adult ranges", () => {
  it("blood pressure follows the ESC/ESH office categories, the higher of the two numbers decides", () => {
    expect(bpLevel(115, 75)).toEqual({ tone: "normal", level: "bpOptimal" });
    expect(bpLevel(125, 82)).toEqual({ tone: "normal", level: "bpNormal" });
    expect(bpLevel(128, 86)).toEqual({ tone: "borderline", level: "bpHighNormal" });
    expect(bpLevel(145, 80)).toEqual({ tone: "high", level: "bp1" });
    expect(bpLevel(120, 102)).toEqual({ tone: "high", level: "bp2" });
    expect(bpLevel(185, 95)).toEqual({ tone: "critical", level: "bp3" });
    expect(bpLevel(85, 55)).toEqual({ tone: "low", level: "bpLow" });
  });
  it("pulse, SpO2, temperature, glucose", () => {
    expect(pulseLevel(52).tone).toBe("low");
    expect(pulseLevel(72).tone).toBe("normal");
    expect(pulseLevel(95).tone).toBe("borderline");
    expect(pulseLevel(118).level).toBe("tachy");
    expect(spo2Level(97).tone).toBe("normal");
    expect(spo2Level(92).tone).toBe("low");
    expect(spo2Level(86).tone).toBe("critical");
    expect(tempLevel(36.6).tone).toBe("normal");
    expect(tempLevel(37.4).level).toBe("subfebrile");
    expect(tempLevel(38.5).level).toBe("fever");
    expect(glucoseLevel(5).tone).toBe("normal");
    expect(glucoseLevel(6.2).level).toBe("prediabetes");
    expect(glucoseLevel(8).level).toBe("hyperglycaemia");
  });
  it("BMI is worked out from weight and height and classed after WHO", () => {
    expect(bmiOf(80, 175)).toBe(26.1);
    expect(bmiOf(80, undefined)).toBeNull();
    expect(bmiLevel(17).level).toBe("underweight");
    expect(bmiLevel(22).level).toBe("norm");
    expect(bmiLevel(27).level).toBe("overweight");
    expect(bmiLevel(32).level).toBe("obesity1");
    expect(bmiLevel(37).level).toBe("obesity2");
    expect(bmiLevel(41).tone).toBe("critical");
  });
  it("waist depends on sex and is not judged without it", () => {
    expect(waistLevel(90, "MALE")?.tone).toBe("normal");
    expect(waistLevel(90, "FEMALE")?.level).toBe("abdominal");
    expect(waistLevel(90, "UNKNOWN")).toBeNull();
  });
  it("the paper has a short word for every measurement and reading, in all four languages", async () => {
    for (const l of ["uz-Latn", "uz-Cyrl", "ru", "en"]) {
      const m = (await import(`../messages/${l}.json`)).default as { vitalNorm: Record<"row" | "level", Record<string, string>>; vitalShort: Record<"row" | "level", Record<string, string>> };
      for (const part of ["row", "level"] as const) {
        expect(Object.keys(m.vitalShort[part])).toEqual(Object.keys(m.vitalNorm[part]));
        for (const word of Object.values(m.vitalShort[part])) expect(word.length).toBeLessThanOrEqual(10);
      }
    }
  });

  it("the table lists what was measured, in reading order, with the rhythm and BMI", () => {
    const v: Record<string, number> = { SYSTOLIC_BP: 150, DIASTOLIC_BP: 95, HEART_RATE: 88, PULSE_RHYTHM: 1, SPO2: 96, WEIGHT: 92, HEIGHT: 170 };
    const rows = vitalRows((k) => v[k], "MALE");
    expect(rows.map((r) => r.key)).toEqual(["bp", "pulse", "rhythm", "spo2", "weight", "height", "bmi"]);
    expect(rows.find((r) => r.key === "bp")).toMatchObject({ value: "150/95", tone: "high", level: "bp1", norm: "bp" });
    expect(rows.find((r) => r.key === "rhythm")).toMatchObject({ tone: "high", level: "irregular" });
    expect(rows.find((r) => r.key === "bmi")).toMatchObject({ value: "31.8", level: "obesity1" });
    expect(rows.find((r) => r.key === "weight")).toMatchObject({ tone: null, norm: "" });
    expect(vitalRows(() => undefined, "MALE")).toEqual([]);
  });
});

describe("the visit paper's values", () => {
  const vitals = [
    { kind: "SYSTOLIC_BP", value: 130, measuredAt: new Date("2026-12-13T05:00:00Z") },
    { kind: "SYSTOLIC_BP", value: 150, measuredAt: new Date("2026-12-13T06:00:00Z") },
    { kind: "DIASTOLIC_BP", value: 90, measuredAt: new Date("2026-12-13T06:00:00Z") },
    { kind: "HEART_RATE", value: 70, measuredAt: new Date("2026-12-13T06:00:00Z") },
  ];
  it("takes the latest reading of each kind", () => {
    const get = latestVitals(vitals);
    expect(get("SYSTOLIC_BP")).toBe(150);
    expect(get("SPO2")).toBeUndefined();
  });
  it("with the table on the paper, the examination only gets its blanks filled", () => {
    const get = (k: string) => ({ SYSTOLIC_BP: "150", DIASTOLIC_BP: "90", HEART_RATE: "70" })[k];
    expect(examinationWithVitals("Юрак тонлари ритмик. А/Б __/__ мм.сим.уст.", get, t, false)).toBe("Юрак тонлари ритмик. А/Б 150/90 мм.сим.уст.");
    expect(examinationWithVitals("Юрак тонлари ритмик. А/Б __/__ мм.сим.уст.", get, t)).toContain("clinic.paperVitals.pulse");
  });
  it("the next visit block: booked time and turn, planned services and tests to bring", () => {
    const n = nextVisitView(
      { encounter: { nextVisitDate: new Date("2027-01-15T00:00:00Z") }, returnVisit: { startsAt: new Date("2027-01-15T04:40:00Z"), turn: 3 }, nextServices: ["Kardiolog ko'ruvi", "EXO"], bring: [], nextNote: " Och  qoringa " },
      t,
      "Asia/Tashkent",
    );
    expect(n).toEqual({ date: "15.01.2027", time: "09:40", turn: 3, services: ["Kardiolog ko'ruvi", "EXO"], labs: [], note: "Och qoringa" });
    expect(nextVisitView({ encounter: { nextVisitDate: null } }, t, "Asia/Tashkent")).toBeNull();
    expect(nextVisitView({ encounter: { nextVisitDate: new Date("2027-02-01T00:00:00Z") } }, t, "Asia/Tashkent")).toMatchObject({ date: "01.02.2027", time: null, turn: null });
  });
});

describe("chart axis ticks", () => {
  it("gives a few round ticks inside the range", async () => {
    const { niceTicks } = await import("@/components/vital-charts");
    expect(niceTicks(78, 176)).toEqual([100, 125, 150, 175]);
    expect(niceTicks(55, 101)).toEqual([60, 80, 100]);
    expect(niceTicks(17, 35)).toEqual([20, 25, 30, 35]);
  });
});
