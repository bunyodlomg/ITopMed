import type { TemplateField } from "./diagnostic-template";
import { searchText } from "./search-text";

/**
 * A study blank read organ by organ ("Жигар: …", "Ўт пуфаги: …", "Ўнг буйрак: …"),
 * shared by the editor and the server:
 *  - an organ the doctor left as the blank opened it (no number typed, no word
 *    changed) is not printed when others were filled - the doctor sees which
 *    ones and can switch each back on;
 *  - the doctor's own remark on an organ is printed right under it;
 *  - inside a printed line, a measure left empty goes away with its words
 *    ("эни- {{w}} мм (N-45-65 мм)"), so no gap is left in the middle.
 */

const KEY = /\{\{\s*([a-zA-Z0-9]+)(?::N)?\s*\}\}/g;
const VALUE_KEY = /\{\{\s*([a-zA-Z0-9]+)\s*\}\}/g;
const keysOf = (line: string) => [...line.matchAll(VALUE_KEY)].map((m) => m[1]!);

/**
 * Whole names only: "Жигар контурлари" and "Талоқ венаси" are more about the organ above them, not
 * another organ. A name that is not here stays with the organ before it (more is printed, never less).
 */
const ORGANS = new Set(
  [
    "jigar", "o't pufagi", "o't qopi", "oshqozon", "oshqozon osti bezi", "taloq", "buyrak", "buyraklar", "siydik qopi", "siydik pufagi", "qovuq", "prostata", "prostata bezi",
    "bachadon", "bachadon bo'yni", "bachadon naylari", "bachadon ortiqlari", "ortiqlari", "tuxumdon", "tuxumdonlar", "qalqonsimon bez", "bo'yin qismi", "limfa tugunlari", "limfa bezlari", "sut bezi", "sut bezlari",
    "печень", "желчный пузырь", "поджелудочная железа", "желудок", "селезенка", "почка", "почки", "мочевой пузырь", "предстательная железа", "матка", "шейка матки", "яичник", "яичники", "щитовидная железа", "перешеек", "лимфоузлы", "лимфатические узлы", "молочная железа", "молочные железы",
  ].map(searchText),
);
/** Only with a side in front ("Ўнг бўлак", "Чап тухум"): the bare word is an ordinary one. */
const SIDED = new Set(["bo'lak", "tuxum", "ortiq", "доля", "яичко"].map(searchText));
const SIDES = ["o'ng", "chap", "правая", "левая", "правый", "левый", "правое", "левое"].map(searchText);
/** What belongs to no organ: the closing remarks. */
const CLOSING = ["qo'shimcha", "дополнит", "xulosa", "заключение", "izoh"].map(searchText);

export interface OrganGroup {
  /** First line and the line after the last one. */
  start: number;
  end: number;
  label: string;
}

/** "Ўнг буйрак: Ўлчамлари: …" → "Ўнг буйрак"; a heading on its own line too. */
function opening(line: string): string | null {
  const m = /^\s*(?:\d+\.\s*)?([^:{},.;]{2,45}?)\s*(?::|$)/u.exec(line);
  return m ? m[1]! : null;
}

function isOrgan(label: string): boolean {
  const s = searchText(label.replace(/\(.*$/, ""));
  const side = SIDES.find((x) => s.startsWith(`${x} `));
  const name = side ? s.slice(side.length + 1) : s;
  return ORGANS.has(name) || Boolean(side && SIDED.has(name));
}

/** The organs of a blank, in order. Fewer than two: the blank is about one thing and is always printed whole. */
export function organGroups(body: string): OrganGroup[] {
  const lines = body.split(/\r?\n/);
  const out: OrganGroup[] = [];
  let cur: OrganGroup | null = null;
  lines.forEach((line, i) => {
    const label = opening(line);
    if (!label) return;
    const s = searchText(label);
    // "Талоқ: бўйи …" and then "Талоқ: контурлари …": still the same organ.
    if (cur && s === searchText(cur.label)) return;
    if (isOrgan(label)) {
      if (cur) cur.end = i;
      cur = { start: i, end: lines.length, label };
      out.push(cur);
    } else if (cur && (CLOSING.some((c) => s.startsWith(c)) || (!line.includes(":") && !line.includes("{{")))) {
      // The closing remarks, or a heading of something else ("Суммар ҳажми").
      cur.end = i;
      cur = null;
    }
  });
  const filled = out.filter((g) => lines.slice(g.start, g.end).some((l) => keysOf(l).length));
  // A blank that opens with something else (gestation dates, the foetus) is not read organ by organ:
  // its own lines could end up inside an "organ" and be left out.
  const first = filled[0];
  const opensWithOrgans = first !== undefined && lines.slice(0, first.start).every((l) => !keysOf(l).length);
  return filled.length >= 2 && opensWithOrgans ? filled : [];
}

/** Keys of the blanks inside an organ's lines. */
export function organKeys(body: string, g: OrganGroup): string[] {
  return body.split(/\r?\n/).slice(g.start, g.end).flatMap(keysOf);
}

/** Did the doctor write anything there: a value that is not the blank's usual wording. */
export function organTouched(body: string, g: OrganGroup, fields: TemplateField[], values: Record<string, string>): boolean {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  return organKeys(body, g).some((k) => {
    const v = (values[k] ?? "").trim();
    return v !== "" && v !== (byKey.get(k)?.normal ?? "").trim();
  });
}

/**
 * Which organs stay off the paper: the untouched ones, once at least one organ was filled; a remark
 * keeps an organ on; `choice` is the doctor's own switch and always wins.
 */
export function skippedOrgans(body: string, fields: TemplateField[], values: Record<string, string>, notes: Record<number, string>, choice: Record<number, boolean>): Set<number> {
  const groups = organGroups(body);
  const on = groups.map((g, i) => organTouched(body, g, fields, values) || Boolean(notes[i]?.trim()));
  const any = on.some(Boolean);
  return new Set(groups.map((_, i) => i).filter((i) => (choice[i] !== undefined ? !choice[i] : any && !on[i])));
}

const remark = (text: string) => {
  // A remark is text, never a blank of the report; it ends like a sentence (so it does not read as a heading).
  const s = text.replace(/\{\{/g, "{ {").replace(/\s+/g, " ").trim().slice(0, 1000);
  return s && !/[.!?]$/.test(s) ? `${s}.` : s;
};

/** The blank as this patient's paper has it: skipped organs out, remarks under their organ. */
export function applyOrgans(body: string, skip: ReadonlySet<number>, notes: Record<number, string>): string {
  const groups = organGroups(body);
  if (!groups.length) return body;
  const lines = body.split(/\r?\n/);
  const out: string[] = [];
  let i = 0;
  groups.forEach((g, n) => {
    out.push(...lines.slice(i, g.start));
    if (!skip.has(n)) {
      out.push(...lines.slice(g.start, g.end));
      const r = remark(notes[n] ?? "");
      if (r) out.push(r);
    }
    i = g.end;
  });
  out.push(...lines.slice(i));
  return out.join("\n");
}

/** Keys that appear only in skipped organs: not examined, so not kept as findings. */
export function skippedKeys(body: string, skip: ReadonlySet<number>): string[] {
  if (!skip.size) return [];
  const rest = new Set([...applyOrgans(body, skip, {}).matchAll(KEY)].map((m) => m[1]!));
  return [...new Set(keysOf(body))].filter((k) => !rest.has(k));
}

/** Clauses of a line: split after "," ";" "." + space, never inside brackets. */
function clauses(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i]!;
    if (c === "(") depth++;
    else if (c === ")") depth = Math.max(0, depth - 1);
    else if (depth === 0 && /[,;.]/.test(c) && /\s/.test(line[i + 1] ?? "")) {
      out.push(line.slice(from, i + 1));
      while (/\s/.test(line[i + 1] ?? "")) i++;
      from = i + 1;
    }
  }
  if (from < line.length) out.push(line.slice(from));
  return out;
}

/** A line with some blanks empty: their clauses go, the organ's name and the rest stay. */
export function withoutEmptyClauses(line: string, values: Record<string, string>): string {
  const empty = (k: string) => !(values[k] ?? "").trim();
  const keys = keysOf(line);
  if (!keys.some(empty) || keys.every(empty)) return line;
  const parts = clauses(line);
  if (parts.length < 2) return line;
  const gone = parts.map((p) => {
    const k = keysOf(p);
    return k.length > 0 && k.every(empty);
  });
  if (!gone.some(Boolean)) return line;
  const out: string[] = [];
  let carry = "";
  parts.forEach((p, i) => {
    if (gone[i]) {
      const before = p.slice(0, p.indexOf("{{"));
      const next = parts.find((_, j) => j > i && !gone[j]);
      // "Ўлчамлари: узунлиги- …, эни- …": the next measure still needs the words before the colon.
      const all = before.lastIndexOf(":");
      const first = before.indexOf(":");
      const keep = all < 0 ? "" : next && /^(\p{Ll}|\{\{)/u.test(next) ? before.slice(0, all + 1) : i === 0 && first < all ? before.slice(0, first + 1) : "";
      if (keep.trim()) carry = keep.trim();
      return;
    }
    out.push(carry ? `${carry} ${p}` : p);
    carry = "";
  });
  return out.reduce((a, b) => `${/^\p{Lu}/u.test(b) ? a.replace(/[,;]$/, ".") : a} ${b}`).replace(/[,;]\s*$/, ".");
}

/**
 * The line that names the organ is left out when none of its measures was typed ("Чап буйрак: Ўлчамлари: …");
 * the name then goes to the organ's next printed line, so a finding is never left without its organ.
 */
export function withOrganNames(body: string, values: Record<string, string>): string {
  const groups = organGroups(body);
  if (!groups.length) return body;
  const lines = body.split(/\r?\n/);
  const dropped = (l: string) => {
    const k = keysOf(l);
    return k.length > 0 && k.every((x) => !(values[x] ?? "").trim());
  };
  for (const g of groups) {
    if (!dropped(lines[g.start]!)) continue;
    const next = lines.findIndex((l, i) => i > g.start && i < g.end && l.trim() !== "" && !dropped(l));
    if (next > 0) lines[next] = `${g.label}: ${lines[next]}`;
  }
  return lines.join("\n");
}
