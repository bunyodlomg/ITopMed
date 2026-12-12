import { withOrganNames, withoutEmptyClauses } from "./report-organs";
import { DIAGNOSTIC_KINDS, type DiagnosticKindKey } from "./diagnostics";

/**
 * Clinic-defined diagnostic report templates (UZI types, echo, ECG…).
 *
 * The clinic (its doctors) defines the fields, their units, THEIR normal
 * ranges and the report text - ITop Med ships no clinical norms of its own.
 * Fields are written one per line, columns separated by "|":
 *
 *   key | Label | unit | min-max | normal text
 *   fhr | Yurak urishi, 1 daqiqada | marta | 115-160 |
 *   movements | Harakati |  |  | me'yorda
 *
 *  - key: latin letters/digits, used as {{key}} in the report text;
 *  - min-max: optional numeric normal range (a number outside it is flagged);
 *  - normal text: optional value put in by "Fill normal".
 * The report text contains {{key}} placeholders; a line whose placeholders
 * are all empty is left out of the printed report.
 *
 * Two optional columns follow, as on the doctor's Word blanks:
 *
 *   key | Label | unit | min-max | normal text | choices | norms by age
 *   liverEcho | Эхогенлиги |  |  | меъёрда | меъёрда; кучайган; пасайган
 *   rkLength | Ўнг буйрак узунлиги | мм | 80-130 |  |  | 0: 40-45; 1: 62-70; 2-5: 65-73
 *
 *  - choices: the words the doctor picks from (Word's drop-down), separated by
 *    ";" - the blank still takes any other text;
 *  - norms by age: "years: min-max" separated by ";" ("0" = under one year,
 *    "2-5" = from 2 to 5 full years, "—" = no norm at that age). A patient of
 *    an age no band covers gets the main min-max. The clinic's own tables.
 * {{key:N}} in the report text prints the norm that applies to this patient,
 * in the blank's own style "(N-80-130 мм)", and nothing when there is none.
 */

export interface AgeRange {
  from: number;
  to: number;
  /** Both absent: no norm at this age (the main range does not apply either). */
  min?: number;
  max?: number;
  /** "x": not examined at this age (a boy's prostate): no usual wording, so its line is left off the paper. */
  skip?: true;
}

export interface TemplateField {
  key: string;
  label: string;
  unit?: string;
  min?: number;
  max?: number;
  normal?: string;
  /** Words to pick from (the blank still takes free text). */
  options?: string[];
  /** The clinic's norms for children, by full years of age. */
  ages?: AgeRange[];
  /** Examined in this sex only (the prostate): for the other, no usual wording and its line is left off the paper. */
  sex?: "MALE" | "FEMALE";
}

const SEX_WORDS: Record<string, "MALE" | "FEMALE"> = {
  m: "MALE", erkak: "MALE", "эркак": "MALE", "муж": "MALE", male: "MALE",
  f: "FEMALE", ayol: "FEMALE", "аёл": "FEMALE", "жен": "FEMALE", female: "FEMALE",
};

export interface DiagnosticTemplateContent {
  study: DiagnosticKindKey;
  fields: TemplateField[];
  body: string;
  conclusion?: string;
  /** The clinic's reference tables shown beside the blank (see parseRefTables). */
  refs?: string;
}

const KEY = /^[a-zA-Z][a-zA-Z0-9]{0,39}$/;
const num = (s: string) => Number(s.trim().replace(",", "."));
const RANGE = /^\s*(-?[\d.,]+)\s*[-–]\s*(-?[\d.,]+)\s*$/;
/** A number as the clinic writes it (decimal comma). */
const dec = (n: number) => String(n).replace(".", ",");

function parseRange(s: string): { min: number; max: number } | null {
  const m = RANGE.exec(s);
  if (!m || !Number.isFinite(num(m[1]!)) || !Number.isFinite(num(m[2]!)) || num(m[1]!) > num(m[2]!)) return null;
  return { min: num(m[1]!), max: num(m[2]!) };
}

/** "0: 40-45; 2-5: 65-73; 6-17: —" -> bands; null when any part is unreadable. */
export function parseAgeRanges(text: string): AgeRange[] | null {
  const out: AgeRange[] = [];
  for (const part of text.split(";").map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\s*:\s*(.+)$/.exec(part);
    if (!m) return null;
    const from = Number(m[1]);
    const to = m[2] !== undefined ? Number(m[2]) : from;
    if (from > to || to > 120) return null;
    const value = m[3]!.trim();
    if (/^[xх×]$/i.test(value)) {
      out.push({ from, to, skip: true });
      continue;
    }
    if (/^[—–-]$/.test(value)) {
      out.push({ from, to });
      continue;
    }
    const r = parseRange(value);
    if (!r) return null;
    out.push({ from, to, ...r });
  }
  return out.length && out.length <= 30 ? out : null;
}

function ageRangesText(ages: AgeRange[]): string {
  return ages.map((a) => `${a.from === a.to ? a.from : `${a.from}-${a.to}`}: ${a.skip ? "x" : a.min !== undefined && a.max !== undefined ? `${a.min}-${a.max}` : "—"}`).join("; ");
}

/** Parses the one-line-per-field format; returns the 1-based numbers of bad lines. */
export function parseFieldLines(text: string): { fields: TemplateField[]; badLines: number[] } {
  const fields: TemplateField[] = [];
  const badLines: number[] = [];
  const seen = new Set<string>();
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const [key = "", label = "", unit = "", range = "", normal = "", choices = "", ages = ""] = line.split("|").map((c) => c.trim());
    if (!KEY.test(key) || !label || label.length > 120 || unit.length > 20 || normal.length > 300 || seen.has(key)) return badLines.push(i + 1);
    const f: TemplateField = { key, label, ...(unit ? { unit } : {}), ...(normal ? { normal } : {}) };
    if (range) {
      const r = parseRange(range);
      if (!r) return badLines.push(i + 1);
      f.min = r.min;
      f.max = r.max;
    }
    if (choices) {
      const options = [...new Set(choices.split(";").map((o) => o.trim()).filter(Boolean))];
      if (options.length > 20 || options.some((o) => o.length > 200)) return badLines.push(i + 1);
      if (options.length) f.options = options;
    }
    if (ages) {
      const parts = ages.split(";").map((p) => p.trim()).filter(Boolean);
      const sexes = parts.filter((p) => SEX_WORDS[p.toLowerCase()]);
      if (sexes.length > 1) return badLines.push(i + 1);
      if (sexes.length) f.sex = SEX_WORDS[sexes[0]!.toLowerCase()];
      const rest = parts.filter((p) => !SEX_WORDS[p.toLowerCase()]).join("; ");
      if (rest) {
        const a = parseAgeRanges(rest);
        if (!a) return badLines.push(i + 1);
        f.ages = a;
      }
    }
    seen.add(key);
    fields.push(f);
  });
  if (fields.length > 80) badLines.push(81);
  return { fields, badLines };
}

export function fieldLines(fields: TemplateField[]): string {
  return fields
    .map((f) => {
      const cols = [f.key, f.label, f.unit ?? "", f.min !== undefined && f.max !== undefined ? `${f.min}-${f.max}` : "", f.normal ?? ""];
      const last = [f.sex ? (f.sex === "MALE" ? "M" : "F") : "", f.ages?.length ? ageRangesText(f.ages) : ""].filter(Boolean).join("; ");
      if (f.options?.length || last) cols.push((f.options ?? []).join("; "));
      if (last) cols.push(last);
      return cols.join(" | ");
    })
    .join("\n");
}

/** Placeholders in the report text that are not defined as fields ({{key}} and {{key:N}}). */
export function unknownPlaceholders(body: string, fields: TemplateField[]): string[] {
  const keys = new Set(fields.map((f) => f.key));
  return [...new Set([...body.matchAll(/\{\{\s*([a-zA-Z0-9]+)(?::N)?\s*\}\}/g)].map((m) => m[1]!))].filter((k) => !keys.has(k));
}

export function parseTemplateContent(content: string): DiagnosticTemplateContent | null {
  try {
    const v = JSON.parse(content) as DiagnosticTemplateContent;
    if (!(DIAGNOSTIC_KINDS as readonly string[]).includes(v.study) || !Array.isArray(v.fields) || typeof v.body !== "string") return null;
    return v;
  } catch {
    return null;
  }
}

/** Full years between the birth date and `on` (UTC dates). */
export function ageInYears(birthDate: Date, on: Date = new Date()): number {
  let age = on.getUTCFullYear() - birthDate.getUTCFullYear();
  if (on.getUTCMonth() < birthDate.getUTCMonth() || (on.getUTCMonth() === birthDate.getUTCMonth() && on.getUTCDate() < birthDate.getUTCDate())) age--;
  return Math.max(0, age);
}

/**
 * The fields with the norm that applies at this age: a band of the clinic's
 * age table replaces the main range ("—" removes it, "x" also the usual wording);
 * no band, or no age known, keeps the main range. A field for the other sex
 * loses its range and usual wording. `ages` and `sex` are dropped from the result.
 */
export function fieldsForAge(fields: TemplateField[], age: number | null | undefined, sex?: string | null): TemplateField[] {
  return fields.map((f) => {
    if (f.sex) {
      const { sex: only, ...plain } = f;
      if (sex && sex !== only) {
        delete plain.min;
        delete plain.max;
        delete plain.normal;
        delete plain.ages;
        return plain;
      }
      f = plain;
    }
    if (!f.ages) return f;
    const { ages, ...rest } = f;
    const band = age === null || age === undefined ? undefined : ages.find((a) => age >= a.from && age <= a.to);
    if (!band) return rest;
    const out: TemplateField = { ...rest };
    delete out.min;
    delete out.max;
    if (band.skip) delete out.normal;
    return band.min !== undefined && band.max !== undefined ? { ...out, min: band.min, max: band.max } : out;
  });
}

/**
 * {{key:N}} replaced by the field's norm in the blank's style, "(N-80-130 мм)",
 * or by nothing when the field has none (a stray space before punctuation goes too).
 */
export function withNorms(body: string, fields: TemplateField[]): string {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  // The blank's own style: "(N — 80–130 мм)" where it writes norms that way, else "(N-80-130 мм)".
  const spaced = /\(N — /.test(body);
  const norm = (min: number, max: number, unit?: string) => (spaced ? `(N — ${dec(min)}–${dec(max)}` : `(N-${dec(min)}-${dec(max)}`) + (unit ? ` ${unit}` : "") + ")";
  return body
    .split(/\r?\n/)
    .map((line) => {
      if (!/\{\{\s*[a-zA-Z0-9]+:N\s*\}\}/.test(line)) return line;
      return line
        .replace(/\{\{\s*([a-zA-Z0-9]+):N\s*\}\}/g, (_, key: string) => {
          const f = byKey.get(key);
          return f && f.min !== undefined && f.max !== undefined ? norm(f.min, f.max, f.unit) : "";
        })
        .replace(/[ \t]+([,.;:)])/g, "$1")
        .replace(/[ \t]{2,}/g, " ");
    })
    .join("\n");
}

// ───────────── Reference tables ─────────────

export interface RefTable {
  title: string;
  head: string[];
  rows: string[][];
}

/**
 * The clinic's own reference tables (norms by age, Doppler values, FIGO types…),
 * written as plain text: "# Title" starts a table, its next line is the header,
 * every other line a row; cells separated by "|". Shown beside the blank only.
 */
export function parseRefTables(text: string | undefined): RefTable[] {
  const out: RefTable[] = [];
  let cur: RefTable | null = null;
  for (const raw of (text ?? "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const title = /^#\s*(.+)$/.exec(line);
    if (title) {
      cur = { title: title[1]!.trim(), head: [], rows: [] };
      out.push(cur);
      continue;
    }
    if (!cur) {
      cur = { title: "", head: [], rows: [] };
      out.push(cur);
    }
    const cells = line.split("|").map((c) => c.trim());
    if (!cur.head.length) cur.head = cells;
    else cur.rows.push(cells);
  }
  return out;
}

/**
 * Whether a row's age cell ("Новорожденные", "1 год", "7-9", "13-16 лет",
 * "Больше 15", "Взрослые") covers this age in full years. Unknown cells never match.
 */
export function ageCellMatches(cell: string, age: number): boolean {
  const c = cell.toLowerCase().replace(/\s+/g, " ").trim();
  if (/новорожд|newborn|чақалоқ|chaqaloq/.test(c)) return age === 0;
  if (/взросл|adult|катта|katta/.test(c)) return age >= 18;
  const more = /(больше|старше|более|over|>)\s*(\d{1,3})/.exec(c);
  if (more) return age > Number(more[2]);
  const r = /^(\d{1,3})\s*[-–]\s*(\d{1,3})\b/.exec(c);
  if (r) return age >= Number(r[1]) && age <= Number(r[2]);
  const one = /^(\d{1,3})\b/.exec(c);
  if (one) return age === Number(one[1]);
  return false;
}

export type Flag = "LOW" | "HIGH" | null;

/** LOW / HIGH against the clinic's own range; text values and fields without a range are never flagged. */
export function flagOf(field: TemplateField, value: string | number | undefined): Flag {
  if (value === undefined || value === "" || field.min === undefined || field.max === undefined) return null;
  const n = typeof value === "number" ? value : num(String(value));
  if (!Number.isFinite(n)) return null;
  return n < field.min ? "LOW" : n > field.max ? "HIGH" : null;
}

/** Values entered for a template: trimmed text, numbers kept as typed (validated to be numbers when a range exists). */
export function parseTemplateValues(fields: TemplateField[], raw: Record<string, string>): { values: Record<string, string>; errors: string[] } {
  const values: Record<string, string> = {};
  const errors: string[] = [];
  for (const f of fields) {
    const v = (raw[`f_${f.key}`] ?? "").trim();
    if (!v) continue;
    if (v.length > 1000) errors.push(f.key);
    else if (f.min !== undefined && !Number.isFinite(num(v))) errors.push(f.key);
    else values[f.key] = v;
  }
  return { values, errors };
}

/**
 * Text of the report: placeholders replaced; lines whose placeholders are all empty are dropped.
 * With `fields`, {{key:N}} norms are written in first (see withNorms).
 */
export function renderReport(body: string, values: Record<string, string>, fields?: TemplateField[]): { text: string; parts: { text: string; key?: string }[][] } {
  if (fields) body = withNorms(body, fields);
  const re = /\{\{\s*([a-zA-Z0-9]+)\s*\}\}/g;
  const lines: { text: string; key?: string }[][] = [];
  for (const full of withOrganNames(body, values).split(/\r?\n/)) {
    const keys = [...full.matchAll(re)].map((m) => m[1]!);
    if (keys.length && keys.every((k) => !(values[k] ?? "").trim())) continue;
    const line = withoutEmptyClauses(full, values);
    const parts: { text: string; key?: string }[] = [];
    let last = 0;
    for (const m of line.matchAll(re)) {
      parts.push({ text: line.slice(last, m.index) });
      parts.push({ text: values[m[1]!] ?? "", key: m[1]! });
      last = m.index! + m[0].length;
    }
    parts.push({ text: line.slice(last) });
    lines.push(parts.filter((p) => p.text !== ""));
  }
  return { text: lines.map((l) => l.map((p) => p.text).join("")).join("\n"), parts: lines };
}
