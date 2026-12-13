import { flagOf, withNorms, type Flag, type TemplateField } from "./diagnostic-template";
import { withOrganNames, withoutEmptyClauses } from "./report-organs";

/**
 * A study report laid out the way the doctor's own Word reports are printed
 * (Farhod MedServis echo and ultrasound blanks):
 * - a line of the blank with no blanks in it and no sentence in it
 *   ("М-режимидаги ўлчамлар (Teicholz усулида)", "Ўнг бўлак") is a heading;
 * - runs of paired measures ("КДР {{a}} см (3,8-5,6 см) · КДО {{b}} мл (110-147 мл)")
 *   become one table: name, value, normal range for each pair;
 * - the organ or measure that opens a line ("Жигар:", "Ўт пуфаги: шакли:",
 *   "Ўнг қоринча – …") is bold;
 * - a value outside the clinic's range is flagged (printed red, with its arrow).
 * Lines whose blanks were all left empty are dropped, a measure left empty inside a
 * line goes with its own words (unless `full`: then the whole blank is printed as the clinic's
 * printed form has it, empty places left blank, table rows included), and {{key:N}} prints the
 * norm that applies to this patient, as in renderReport().
 */

export interface ReportPart {
  text: string;
  key?: string;
  flag?: Flag;
  bold?: boolean;
}

export interface ReportCell {
  label: string;
  value: string;
  unit: string;
  norm: string;
  flag: Flag;
}

export type ReportBlock = { t: "heading"; text: string } | { t: "line"; parts: ReportPart[] } | { t: "table"; rows: ReportCell[][] };

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9]+)\s*\}\}/g;
const keysOf = (line: string) => [...line.matchAll(PLACEHOLDER)].map((m) => m[1]!);

/** "КДР {{lvedd}} см (3,8-5,6 см)" → label, key, unit, norm. */
const MEASURE = /^\s*([^{}]+?)\s*[–—-]?\s*\{\{\s*([a-zA-Z0-9]+)\s*\}\}\s*([^(){}]*?)\s*(?:\(([^{}]*)\))?\s*[.,;]?\s*$/;

function measures(line: string): { label: string; key: string; unit: string; norm: string }[] | null {
  const segs = line.split(/\s+·\s+/);
  if (segs.length < 2 || segs.length > 3) return null;
  const out = [];
  for (const s of segs) {
    const m = MEASURE.exec(s);
    if (!m || m[1]!.length > 40) return null;
    out.push({ label: m[1]!.trim(), key: m[2]!, unit: m[3]!.trim(), norm: (m[4] ?? "").trim() });
  }
  return out;
}

/** A line of the blank that is only a heading: no blank, no number, no sentence. */
export function isHeadingLine(line: string): boolean {
  const s = line.trim().replace(/:$/, "");
  return s.length >= 3 && s.length <= 70 && !/\{\{/.test(s) && !/\d/.test(s) && !/[.;!?]$/.test(s) && !/[.:]\s/.test(s) && /^\p{Lu}/u.test(s);
}

const UPPER_START = /^\p{Lu}/u;

/**
 * How many characters at the start of a line's opening text are its label:
 * "Жигар: Ўлчамлари: …" → "Жигар:", "Ўт пуфаги: шакли: …" → "Ўт пуфаги:",
 * "1. Умумий маълумотлар: Ултра …" → "1. Умумий маълумотлар:", and
 * "Ўнг қоринча – " directly before the line's first blank → "Ўнг қоринча".
 * Words inside a sentence ("Бўлаклар бўйлама ўлчамлари: ўнг бўлак …") are not labels.
 */
export function labelLength(text: string, blankFollows: boolean): number {
  const colon = /^((?:\d+\.\s*)?[^.:{}–—]{2,40}?):\s*/u.exec(text);
  if (colon && colon[1]!.trim().split(/\s+/).length <= 5) {
    const rest = text.slice(colon[0].length);
    if (UPPER_START.test(rest) || /^[^\s:]+:/u.test(rest)) return colon[1]!.length + 1;
  }
  if (blankFollows) {
    const dash = /^([^.:{}–—-]{2,40}?)\s*[–—-]\s*$/u.exec(text);
    if (dash && dash[1]!.trim().split(/\s+/).length <= 5 && UPPER_START.test(dash[1]!)) return dash[1]!.length;
  }
  return 0;
}

export function layoutReport(body: string, values: Record<string, string>, fields: TemplateField[], opts: { full?: boolean } = {}): ReportBlock[] {
  const full = Boolean(opts.full);
  const byKey = new Map(fields.map((f) => [f.key, f]));
  const val = (k: string) => (values[k] ?? "").trim();
  const flag = (k: string, v: string): Flag => (byKey.get(k) ? flagOf(byKey.get(k)!, v) : null);
  const blocks: ReportBlock[] = [];
  const lines = withOrganNames(withNorms(body, fields), values).split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const keys = keysOf(line);
    if (!full && keys.length && keys.every((k) => !val(k))) continue;

    // A run of two or more paired-measure lines: one table.
    const first = measures(line);
    if (first) {
      const run: ReturnType<typeof measures>[] = [first];
      let j = i + 1;
      for (; j < lines.length; j++) {
        const m = measures(lines[j]!);
        if (!m || m.length !== first.length) break;
        run.push(m);
      }
      if (run.length >= 2) {
        const rows = run
          .filter((r) => full || r!.some((c) => val(c.key)))
          .map((r) => r!.map((c) => ({ label: c.label, value: val(c.key), unit: c.unit, norm: c.norm, flag: flag(c.key, val(c.key)) })));
        if (rows.length) blocks.push({ t: "table", rows });
        i = j - 1;
        continue;
      }
    }

    if (!keys.length && isHeadingLine(line)) {
      blocks.push({ t: "heading", text: line.trim().replace(/:$/, "") });
      continue;
    }

    const shown = full ? line : withoutEmptyClauses(line, values);
    const parts: ReportPart[] = [];
    let last = 0;
    for (const m of shown.matchAll(PLACEHOLDER)) {
      parts.push({ text: shown.slice(last, m.index) });
      const v = values[m[1]!] ?? "";
      // The whole blank: an empty place stays a gap to write in by hand, as on the printed form.
      parts.push({ text: full && !v.trim() ? "   " : v, key: m[1]!, flag: flag(m[1]!, v) });
      last = m.index! + m[0].length;
    }
    parts.push({ text: shown.slice(last) });
    const kept = parts.filter((p) => p.text !== "");
    // The opening label of the line, bold.
    const head = kept[0];
    if (head && !head.key) {
      const n = labelLength(head.text, kept[1]?.key !== undefined);
      if (n > 0) kept.splice(0, 1, { text: head.text.slice(0, n), bold: true }, ...(head.text.slice(n) ? [{ text: head.text.slice(n) }] : []));
    }
    blocks.push({ t: "line", parts: kept });
  }
  return blocks;
}

/** A value with its unit and, when outside the range, its arrow: "66 мл ↓", "42% ↓". */
export function cellValue(c: Pick<ReportCell, "value" | "unit" | "flag">): string {
  if (!c.value) return "";
  const arrow = c.flag === "HIGH" ? " ↑" : c.flag === "LOW" ? " ↓" : "";
  const unit = c.unit && !/^%/.test(c.unit) ? ` ${c.unit}` : c.unit;
  return `${c.value}${unit}${arrow}`;
}
