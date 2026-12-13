import { searchText } from "./search-text";

/**
 * "Type two letters, pick the line": ranking and text handling for the visit
 * sheet's suggestion list (pure, shared by the browser and the tests). The
 * lines themselves are the doctor's own earlier wording (see doctorLines on
 * the server); nothing is generated.
 */

/** One wording with how often it was used. */
export interface LearnedLine {
  text: string;
  uses: number;
}

/**
 * The lines that match what is typed, Latin or Cyrillic: a line that starts with
 * it first, then one where every typed word starts a word of the line, then the
 * most used. The line already typed in full is not offered again.
 */
export function suggestLines(pool: readonly LearnedLine[], typed: string, opts: { max?: number; min?: number; skip?: readonly string[] } = {}): string[] {
  const q = searchText(typed);
  if (q.replace(/\s/g, "").length < (opts.min ?? 1)) return [];
  const words = q.split(" ").filter(Boolean);
  const skip = new Set((opts.skip ?? []).map(searchText));
  const scored: { text: string; s: number }[] = [];
  for (const p of pool) {
    const hay = searchText(p.text);
    if (!hay || hay === q || skip.has(hay)) continue;
    const parts = hay.split(/[ .,/]+/);
    // "юик" / "YuIK" also finds "Юрак ишемик касаллиги": the first letters of its words.
    const initials = p.text.toLocaleLowerCase("ru").split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((w) => w[0]).join("");
    let s = 0;
    if (hay.startsWith(q)) s = 300;
    else if (words.every((w) => parts.some((x) => x.startsWith(w)))) s = 200;
    else if (words.length === 1 && typed.trim().length >= 2 && initials.startsWith(typed.trim().toLocaleLowerCase("ru"))) s = 150;
    else if (q.length >= 3 && words.every((w) => hay.includes(w))) s = 100;
    else continue;
    scored.push({ text: p.text, s: s + Math.min(p.uses, 90) });
  }
  return scored
    .sort((a, b) => b.s - a.s || a.text.length - b.text.length || a.text.localeCompare(b.text))
    .slice(0, opts.max ?? 8)
    .map((x) => x.text);
}

/** The line the cursor is on: its bounds in the text, its number or bullet, and what is written after it. */
export function lineAt(value: string, pos: number): { start: number; end: number; marker: string; text: string } {
  const start = value.lastIndexOf("\n", pos - 1) + 1;
  let end = value.indexOf("\n", pos);
  if (end < 0) end = value.length;
  const line = value.slice(start, end);
  const marker = /^\s*(?:\d{1,2}\s*[.)]|[•\-–])\s*/.exec(line)?.[0] ?? "";
  return { start, end, marker, text: line.slice(marker.length) };
}

/**
 * A line that may carry one patient's particulars (a phone number, a full date)
 * is not learned as a ready line for others.
 */
export function learnable(line: string): boolean {
  const s = line.trim();
  return s.length >= 3 && s.length <= 300 && !/\d[\d\s()-]{7,}\d/.test(s) && !/\b\d{1,2}[./]\d{1,2}[./]\d{2,4}\b/.test(s) && !/_{2,}/.test(s);
}

/** Counts wordings (letter case, script and spacing folded); the first spelling seen - the newest - is kept. */
export function countLines(lines: Iterable<string>, opts: { min?: number; max?: number } = {}): LearnedLine[] {
  const by = new Map<string, LearnedLine>();
  for (const raw of lines) {
    const text = raw.trim().replace(/\s+/g, " ");
    if (!learnable(text)) continue;
    const k = searchText(text);
    if (!k) continue;
    const cur = by.get(k);
    if (cur) cur.uses += 1;
    else by.set(k, { text, uses: 1 });
  }
  return [...by.values()]
    .filter((x) => x.uses >= (opts.min ?? 1))
    .sort((a, b) => b.uses - a.uses)
    .slice(0, opts.max ?? 400);
}

/** The sentence being written at the end of a line, after an earlier one ("Бош оғриғи. Ю" → "Ю" at 12). */
export function sentenceTail(line: string): { text: string; at: number } | null {
  const m = /^(.*[.;!?,]\s+)(\S[^.;!?,]*)$/u.exec(line);
  return m && m[2]!.trim() ? { text: m[2]!, at: m[1]!.length } : null;
}
