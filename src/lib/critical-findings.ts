import { flagOf, type TemplateField } from "./diagnostic-template";
import type { DiagnosticKindKey } from "./diagnostics";

/**
 * Dangerous cardiac findings in a report the doctor is writing: shown at once as a
 * warning on the blank so they are not missed. The doctor decides what to do; nothing
 * is sent anywhere and nothing is decided for them.
 *
 * Only a few, widely used alarm thresholds (not norms - the clinic's ranges stay the
 * clinic's): heart rate under 40 or over 150 per minute in an adult, QTc 500 ms or
 * more (risk of torsade de pointes), LV ejection fraction under 30 % (ASE: severely
 * reduced), and from the ECG wording: ST elevation, third-degree AV block,
 * ventricular tachycardia or fibrillation. The words are matched in Uzbek (both
 * scripts), Russian and English, and a negated phrase ("элевация йўқ") does not count.
 */
export type CriticalCode = "bradycardia" | "tachycardia" | "longQtc" | "lowEf" | "stElevation" | "avBlock3" | "ventricular";

export interface CriticalFinding {
  code: CriticalCode;
  key: string;
  value: string;
}

const num = (s: string | undefined) => (s === undefined ? NaN : Number(s.trim().replace(",", ".")));

const NEGATION = /(йўқ|йук|yo['ʻ’`]?q|\bнет\b|\bне\s|\bno\b|\bnot\b|aniqlanmadi|аниқланмади|не выявлен)/i;

const WORDS: { code: CriticalCode; keys: string[]; re: RegExp }[] = [
  { code: "stElevation", keys: ["st", "stSegment", "stLeads", "conclusionEcg"], re: /(элевац|elevats|elevation|подъ[её]м|кўтарил|ko['ʻ’]?taril)/i },
  { code: "avBlock3", keys: ["conduction", "avBlock", "rhythm"], re: /(AV|АВ)[^;,.]{0,25}(III|3)\b|(III|3)[^;,.]{0,10}(даража|daraja|степен|degree)[^;,.]{0,15}(AV|АВ)|полная\s+(AV|АВ)|complete\s+(heart|AV)\s+block/i },
  { code: "ventricular", keys: ["rhythm", "ectopy", "arrhythmia"], re: /(қоринча(лар)?\s+(тахикардия|фибрилляц)|qorincha(lar)?\s+(taxikardiya|fibrillyats)|желудочков(ая|ой)\s+(тахикард|фибрилл)|фибрилляция\s+желудоч|ventricular\s+(tachycardia|fibrillation))/i },
];

/** Values that look dangerous, in the order of the blank (one finding per code). */
export function criticalFindings(study: DiagnosticKindKey, fields: TemplateField[], values: Record<string, string>, ageYears: number | null): CriticalFinding[] {
  if (study !== "ECG" && study !== "ECHO") return [];
  const keys = new Set(fields.map((f) => f.key));
  const out: CriticalFinding[] = [];
  const add = (code: CriticalCode, key: string) => {
    if (!out.some((f) => f.code === code)) out.push({ code, key, value: (values[key] ?? "").trim() });
  };
  const adult = ageYears === null || ageYears >= 18;
  for (const key of ["hr", "heartRate"]) {
    const v = num(values[key]);
    if (!keys.has(key) || !Number.isFinite(v) || !adult) continue;
    if (v > 0 && v < 40) add("bradycardia", key);
    if (v > 150) add("tachycardia", key);
  }
  for (const key of ["qtc", "qtcB"]) if (keys.has(key) && num(values[key]) >= 500) add("longQtc", key);
  for (const key of ["efSimpson", "efTeich", "lvef", "ef"]) {
    const v = num(values[key]);
    if (keys.has(key) && Number.isFinite(v) && v > 0 && v < 30) add("lowEf", key);
  }
  for (const w of WORDS) {
    for (const key of w.keys) {
      const v = (values[key] ?? "").trim();
      if (!keys.has(key) || !v) continue;
      // Each clause on its own, so "ST элевацияси йўқ; AV блокада III" still finds the block.
      if (v.split(/[;\n]/).some((clause) => w.re.test(clause) && !NEGATION.test(clause))) add(w.code, key);
    }
  }
  return out;
}

/** Field keys that are not findings: free notes and advice never go into a draft conclusion. */
const NOT_FINDINGS = new Set(["extra", "advice", "notes", "device", "aoNotes", "aoNote", "lvSegments", "findings"]);

/** What the draft states first for these studies, when filled (the ECG's rhythm, rate and axis; the echo's EF). */
const SUMMARY: Partial<Record<DiagnosticKindKey, string[][]>> = {
  ECG: [["rhythm"], ["regular"], ["hr", "heartRate"], ["axis"], ["qtc"]],
  ECHO: [["efSimpson", "efTeich", "lvef"], ["wallMotion"]],
};

export interface DraftWords {
  /** "{label}: {value} — above/below the norm ({min}–{max})", in the paper's script. */
  line: (label: string, value: string, flag: "HIGH" | "LOW", min: number, max: number) => string;
  /** When nothing is outside the clinic's norms. */
  allNormal: string;
}

const withUnit = (f: TemplateField, v: string) => `${v}${f.unit ? ` ${f.unit}` : ""}`;

/**
 * A draft of the conclusion from what the doctor filled in - never a decision: the
 * doctor reads it, changes it and confirms the report. First the study's summary
 * (ECG: rhythm, rate, axis, QTc; echo: EF and wall motion), then every value outside
 * the clinic's range and every finding the doctor changed from the blank's usual
 * wording; when there is none, a line saying the measured values are within the norms.
 */
export function draftConclusion(study: DiagnosticKindKey, fields: TemplateField[], values: Record<string, string>, words: DraftWords): string {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const val = (k: string) => (values[k] ?? "").trim();
  const used = new Set<string>();
  const describe = (f: TemplateField) => {
    const v = val(f.key);
    const flag = flagOf(f, v);
    return flag ? words.line(f.label, withUnit(f, v), flag, f.min!, f.max!) : `${f.label} — ${withUnit(f, v)}`;
  };

  const summary: string[] = [];
  for (const group of SUMMARY[study] ?? []) {
    const key = group.find((k) => byKey.has(k) && val(k));
    if (!key) continue;
    used.add(key);
    summary.push(describe(byKey.get(key)!));
  }

  const deviations: string[] = [];
  for (const f of fields) {
    if (used.has(f.key) || NOT_FINDINGS.has(f.key)) continue;
    const v = val(f.key);
    if (!v) continue;
    const outOfRange = flagOf(f, v) !== null;
    const changedWording = f.normal !== undefined && f.min === undefined && v !== f.normal.trim();
    if (outOfRange || changedWording) deviations.push(describe(f));
  }

  const lines = [summary.join(". "), ...deviations].filter(Boolean);
  if (!deviations.length) lines.push(words.allNormal);
  return lines.join("\n");
}
