/** Measurement series for the record's trend tiles (pure, unit-tested). */
export type Vital = { kind: string; value: { toString(): string }; measuredAt: Date };

/** The kinds a doctor scans first, in reading order. Blood pressure is one tile (systolic/diastolic). */
export const KINDS = ["BP", "HEART_RATE", "WEIGHT", "BMI", "BLOOD_GLUCOSE", "SPO2", "TEMPERATURE", "WAIST"] as const;
export type Kind = (typeof KINDS)[number];

export interface Point {
  at: Date;
  v: number;
  /** Diastolic, for blood pressure. */
  v2?: number;
}

/** Outside the usual adult range: worth a second look (a hint, never a diagnosis). */
export function flag(kind: Kind, p: Point): "high" | "low" | null {
  switch (kind) {
    case "BP":
      return p.v >= 140 || (p.v2 ?? 0) >= 90 ? "high" : p.v < 90 ? "low" : null;
    case "HEART_RATE":
      return p.v > 100 ? "high" : p.v < 50 ? "low" : null;
    case "SPO2":
      return p.v < 94 ? "low" : null;
    case "TEMPERATURE":
      return p.v >= 37.5 ? "high" : p.v < 35.5 ? "low" : null;
    case "BLOOD_GLUCOSE":
      return p.v >= 7 ? "high" : p.v < 3.9 ? "low" : null;
    case "BMI":
      return p.v >= 30 ? "high" : p.v < 18.5 ? "low" : null;
    default:
      return null;
  }
}

const num = (x: { toString(): string }) => Number(x.toString());
export const show = (n: number) => String(Math.round(n * 10) / 10);

/** Builds one series per kind, oldest first; blood pressure pairs the readings taken together. */
export function vitalSeries(vitals: Vital[]): Map<Kind, Point[]> {
  const asc = [...vitals].sort((a, b) => +a.measuredAt - +b.measuredAt);
  const out = new Map<Kind, Point[]>();
  const push = (k: Kind, p: Point) => out.set(k, [...(out.get(k) ?? []), p]);
  const dia = asc.filter((v) => v.kind === "DIASTOLIC_BP");
  let lastHeight: number | null = null;
  for (const v of asc) {
    if (v.kind === "SYSTOLIC_BP") {
      const d = dia.find((x) => Math.abs(+x.measuredAt - +v.measuredAt) < 60_000);
      push("BP", { at: v.measuredAt, v: num(v.value), v2: d ? num(d.value) : undefined });
    } else if (v.kind === "HEIGHT") {
      lastHeight = num(v.value);
    } else if ((KINDS as readonly string[]).includes(v.kind)) {
      push(v.kind as Kind, { at: v.measuredAt, v: num(v.value) });
      if (v.kind === "WEIGHT" && lastHeight && lastHeight > 50) push("BMI", { at: v.measuredAt, v: num(v.value) / (lastHeight / 100) ** 2 });
    }
  }
  return out;
}

