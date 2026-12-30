/**
 * Today's measurements read against the usual adult ranges, for the coloured
 * table on the visit paper and the sheet: blue = below the norm, green = norm,
 * yellow = borderline, red = above it (dark red: far above). A cue for the eye,
 * never a diagnosis: the doctor's own words stay the record.
 *
 * Sources: blood pressure — ESC/ESH 2018 office categories (optimal < 120/80,
 * normal 120–129/80–84, high normal 130–139/85–89, grade 1–3 hypertension);
 * BMI — WHO; SpO2 — ≥ 95 % normal, < 90 % hypoxaemia; pulse 60–90/min (the
 * norm cardiologists here write), > 100 tachycardia; fasting glucose 3.9–5.5,
 * 5.6–6.9 impaired, ≥ 7.0 mmol/l; waist — IDF (men ≤ 94 cm, women ≤ 80 cm).
 * Pure functions (unit-tested).
 */

export type NormTone = "low" | "normal" | "borderline" | "high" | "critical";

export type VitalRowKey = "bp" | "bpLeft" | "pulse" | "rhythm" | "spo2" | "temp" | "weight" | "height" | "bmi" | "waist" | "glucose" | "resp";

/** One line of the table: `level` is a key under vitalNorm.level, `norm` a key under vitalNorm.norm (or ""). */
export interface VitalRow {
  key: VitalRowKey;
  /** The value as printed ("135/85", "24.6"); decimals with a point (the page swaps the separator). */
  value: string;
  /** Key under vitalUnit / vitalNorm.unit, or "" (BMI's kg/m² is vitalNorm.unit.bmi). */
  unit: string;
  tone: NormTone | null;
  level: string | null;
  norm: string;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const txt = (n: number) => String(r1(n));

export function bpLevel(sys: number, dia: number): { tone: NormTone; level: string } {
  if (sys >= 180 || dia >= 110) return { tone: "critical", level: "bp3" };
  if (sys >= 160 || dia >= 100) return { tone: "high", level: "bp2" };
  if (sys >= 140 || dia >= 90) return { tone: "high", level: "bp1" };
  if (sys >= 130 || dia >= 85) return { tone: "borderline", level: "bpHighNormal" };
  if (sys < 90 || dia < 60) return { tone: "low", level: "bpLow" };
  if (sys < 120 && dia < 80) return { tone: "normal", level: "bpOptimal" };
  return { tone: "normal", level: "bpNormal" };
}

export function pulseLevel(v: number): { tone: NormTone; level: string } {
  if (v < 60) return { tone: "low", level: "brady" };
  if (v > 100) return { tone: "high", level: "tachy" };
  if (v > 90) return { tone: "borderline", level: "pulseUpper" };
  return { tone: "normal", level: "norm" };
}

export function spo2Level(v: number): { tone: NormTone; level: string } {
  if (v < 90) return { tone: "critical", level: "hypoxaemia" };
  if (v < 95) return { tone: "low", level: "spo2Low" };
  return { tone: "normal", level: "norm" };
}

export function tempLevel(v: number): { tone: NormTone; level: string } {
  if (v < 35.5) return { tone: "low", level: "hypothermia" };
  if (v >= 38) return { tone: "high", level: "fever" };
  if (v > 37) return { tone: "borderline", level: "subfebrile" };
  return { tone: "normal", level: "norm" };
}

export function bmiLevel(v: number): { tone: NormTone; level: string } {
  if (v < 18.5) return { tone: "low", level: "underweight" };
  if (v < 25) return { tone: "normal", level: "norm" };
  if (v < 30) return { tone: "borderline", level: "overweight" };
  if (v < 35) return { tone: "high", level: "obesity1" };
  if (v < 40) return { tone: "high", level: "obesity2" };
  return { tone: "critical", level: "obesity3" };
}

export function glucoseLevel(v: number): { tone: NormTone; level: string } {
  if (v < 3.9) return { tone: "low", level: "hypoglycaemia" };
  if (v >= 7) return { tone: "high", level: "hyperglycaemia" };
  if (v > 5.5) return { tone: "borderline", level: "prediabetes" };
  return { tone: "normal", level: "norm" };
}

export function waistLevel(v: number, sex: string): { tone: NormTone; level: string } | null {
  const [ok, top] = sex === "MALE" ? [94, 102] : sex === "FEMALE" ? [80, 88] : [0, 0];
  if (!ok) return null;
  if (v > top) return { tone: "high", level: "abdominal" };
  if (v > ok) return { tone: "borderline", level: "waistUp" };
  return { tone: "normal", level: "norm" };
}

export function respLevel(v: number): { tone: NormTone; level: string } {
  if (v < 12) return { tone: "low", level: "bradypnoea" };
  if (v > 20) return { tone: "high", level: "tachypnoea" };
  return { tone: "normal", level: "norm" };
}

/** Body-mass index from kg and cm, one decimal; null without both. */
export function bmiOf(weightKg: number | undefined, heightCm: number | undefined): number | null {
  if (!weightKg || !heightCm || weightKg <= 0 || heightCm <= 0) return null;
  return r1(weightKg / (heightCm / 100) ** 2);
}

/**
 * The rows of today's table, in the order a cardiologist reads them. `get` gives the latest value of
 * a measurement kind (VitalKind); rows without a value are left out.
 */
export function vitalRows(get: (kind: string) => number | undefined, sex: string): VitalRow[] {
  const rows: VitalRow[] = [];
  const add = (key: VitalRowKey, value: string, unit: string, lv: { tone: NormTone; level: string } | null, norm: string = key) =>
    rows.push({ key, value, unit, tone: lv?.tone ?? null, level: lv?.level ?? null, norm: lv ? norm : "" });
  const sys = get("SYSTOLIC_BP");
  const dia = get("DIASTOLIC_BP");
  if (sys !== undefined && dia !== undefined) add("bp", `${txt(sys)}/${txt(dia)}`, "SYSTOLIC_BP", bpLevel(sys, dia));
  const sysL = get("SYSTOLIC_BP_LEFT");
  const diaL = get("DIASTOLIC_BP_LEFT");
  if (sysL !== undefined && diaL !== undefined) add("bpLeft", `${txt(sysL)}/${txt(diaL)}`, "SYSTOLIC_BP", bpLevel(sysL, diaL), "bp");
  const hr = get("HEART_RATE");
  if (hr !== undefined) add("pulse", txt(hr), "HEART_RATE", pulseLevel(hr));
  const rhythm = get("PULSE_RHYTHM");
  if (rhythm !== undefined) add("rhythm", "", "", rhythm === 1 ? { tone: "high", level: "irregular" } : { tone: "normal", level: "regular" });
  const spo2 = get("SPO2");
  if (spo2 !== undefined) add("spo2", txt(spo2), "SPO2", spo2Level(spo2));
  const temp = get("TEMPERATURE");
  if (temp !== undefined) add("temp", txt(temp), "TEMPERATURE", tempLevel(temp));
  const rr = get("RESPIRATORY_RATE");
  if (rr !== undefined) add("resp", txt(rr), "RESPIRATORY_RATE", respLevel(rr));
  const w = get("WEIGHT");
  const h = get("HEIGHT");
  if (w !== undefined) add("weight", txt(w), "WEIGHT", null);
  if (h !== undefined) add("height", txt(h), "HEIGHT", null);
  const bmi = bmiOf(w, h);
  if (bmi !== null) add("bmi", txt(bmi), "bmi", bmiLevel(bmi));
  const waist = get("WAIST");
  if (waist !== undefined) {
    const lv = waistLevel(waist, sex);
    add("waist", txt(waist), "WAIST", lv, sex === "FEMALE" ? "waistFemale" : "waistMale");
  }
  const glu = get("BLOOD_GLUCOSE");
  if (glu !== undefined) add("glucose", txt(glu), "BLOOD_GLUCOSE", glucoseLevel(glu));
  return rows;
}

/** The short visit paper keeps the blood pressure, the pulse and the saturation. */
const SHORT_ROWS: readonly VitalRowKey[] = ["bp", "bpLeft", "pulse", "spo2"];
export const shortVitalRows = (rows: VitalRow[]) => rows.filter((r) => SHORT_ROWS.includes(r.key));

/** Tailwind classes of each tone (colour tokens only; printed in colour). */
export const TONE_CLASS: Record<NormTone, string> = {
  low: "bg-accent-soft text-accent",
  normal: "bg-success-soft text-success",
  borderline: "bg-warning-soft text-warning",
  high: "bg-danger-soft text-danger",
  critical: "bg-danger-solid text-on-accent",
};

/** The dot before a level: a second cue besides the colour (shape differs for low / high). */
export const TONE_MARK: Record<NormTone, string> = { low: "▼", normal: "●", borderline: "▲", high: "▲", critical: "▲▲" };
