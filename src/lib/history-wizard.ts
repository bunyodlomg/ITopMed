/**
 * "Create the history": the cardiologist answers a few questions (chips and
 * short fields) and gets the complaints and history text of the note plus
 * suggested diagnoses to confirm. Suggestions are hints for the doctor — never
 * recorded without a tick — and follow common cardiology reasoning only.
 */
import { bmi as bmiCalc } from "./calculators";

export const COMPLAINTS = [
  "chestPainExertion",
  "chestPainRest",
  "dyspneaExertion",
  "dyspneaRest",
  "palpitations",
  "irregular",
  "headache",
  "dizziness",
  "weakness",
  "edema",
  "syncope",
] as const;
export type Complaint = (typeof COMPLAINTS)[number];

/** Complaints grouped the way a cardiologist asks: pain, breath, rhythm, general. Covers every complaint once. */
export const COMPLAINT_GROUPS: { id: "pain" | "breath" | "rhythm" | "general"; items: Complaint[] }[] = [
  { id: "pain", items: ["chestPainExertion", "chestPainRest"] },
  { id: "breath", items: ["dyspneaExertion", "dyspneaRest", "edema"] },
  { id: "rhythm", items: ["palpitations", "irregular", "syncope"] },
  { id: "general", items: ["headache", "dizziness", "weakness"] },
];

export type DurationUnit = "days" | "weeks" | "months" | "years";
/** One-tap answers to "since when?" (the doctor can still type any number). */
export const DURATION_QUICK: { n: number; unit: DurationUnit }[] = [
  { n: 1, unit: "days" },
  { n: 3, unit: "days" },
  { n: 1, unit: "weeks" },
  { n: 2, unit: "weeks" },
  { n: 1, unit: "months" },
  { n: 3, unit: "months" },
  { n: 6, unit: "months" },
  { n: 1, unit: "years" },
  { n: 3, unit: "years" },
  { n: 5, unit: "years" },
];
/** One-tap answers for "hypertension for how many years" and "highest pressure". */
export const BP_YEARS_QUICK = [1, 3, 5, 10, 15, 20] as const;
export const BP_MAX_QUICK = ["150/90", "160/100", "180/110", "200/120", "220/130"] as const;

/** Adds a medicine to the comma-separated list once (case-insensitive); removes it when it is already there. */
export function toggleListItem(list: string, item: string): string {
  const parts = list
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const i = parts.findIndex((x) => x.toLowerCase() === item.toLowerCase());
  if (i >= 0) parts.splice(i, 1);
  else parts.push(item);
  return parts.join(", ");
}

/** Whether a medicine is already in the comma-separated list. */
export function listHas(list: string, item: string): boolean {
  return list.split(",").some((x) => x.trim().toLowerCase() === item.toLowerCase());
}

export interface HistoryAnswers {
  complaints: Complaint[];
  /** Blood pressure known to rise. */
  bp: "yes" | "no" | "";
  diabetes: "" | "NO" | "TYPE1" | "TYPE2" | "OTHER";
  smoking: "" | "NEVER" | "FORMER" | "CURRENT";
  priorMi: boolean;
  stroke: boolean;
  /** Today's measurements (desk or triage). */
  systolic?: number;
  diastolic?: number;
  weightKg?: number;
  heightCm?: number;
  /** Codes the patient already has (active), not suggested again. */
  existing: string[];
}

/** Suggested ICD-10 codes, most relevant first. */
export function historySuggestions(a: HistoryAnswers): string[] {
  const has = (code: string) => a.existing.some((c) => c === code || c.startsWith(`${code}.`) || code.startsWith(`${c}.`));
  const c = new Set(a.complaints);
  const out: string[] = [];
  const add = (code: string, when: boolean) => {
    if (when && !has(code) && !out.includes(code)) out.push(code);
  };
  const highBp = (a.systolic ?? 0) >= 140 || (a.diastolic ?? 0) >= 90;
  const failure = c.has("edema") && (c.has("dyspneaExertion") || c.has("dyspneaRest"));
  const hypertension = a.bp === "yes" || highBp;
  // Hypertension with signs of heart involvement → hypertensive heart disease; otherwise essential hypertension.
  add("I11.9", hypertension && (failure || c.has("dyspneaExertion")) && !has("I10"));
  add("I10", hypertension && !out.includes("I11.9") && !has("I11") && !has("I13"));
  add("I20.8", c.has("chestPainExertion"));
  add("I50.9", failure);
  add("I49.9", c.has("palpitations") || c.has("irregular"));
  add("R07.4", c.has("chestPainRest") && !c.has("chestPainExertion"));
  add("R55", c.has("syncope"));
  add("I25.2", a.priorMi);
  add("I69.4", a.stroke);
  add("E11", a.diabetes === "TYPE2");
  add("E10", a.diabetes === "TYPE1");
  const b = bmiCalc({ weightKg: a.weightKg, heightCm: a.heightCm });
  add("E66", b.ok && b.value.bmi >= 30);
  add("Z72.0", a.smoking === "CURRENT");
  return out;
}
