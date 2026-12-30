import { medicineIdentity } from "./medicines";
import { searchText } from "./search-text";

/**
 * "Auto-fill" for the visit sheet (pure, shared by server and browser).
 *
 * It decides nothing new: everything it offers is what THIS doctor already
 * wrote for the same diagnosis in their own earlier visits (medicines with the
 * dose / times / days they used, recommendation lines they repeat, the usual
 * interval to the next visit), or the patient's own previous treatment, or a
 * conservative rule on today's measurements (see dx-suggest). The doctor sees
 * it on the sheet, edits it and saves it — nothing is saved by itself.
 */

export interface RxLine {
  drug: string;
  inn: string;
  dose: string;
  frequency: string;
  route: string;
  durationDays: string;
  times: string;
  instructions: string;
  medicineId: string;
}

/** What the doctor did for one diagnosis wording (learned from their own signed visits). */
export interface DxKnowledge {
  /** The wording as the doctor wrote it (most recent spelling). */
  dx: string;
  /** Signed visits with this diagnosis. */
  uses: number;
  /** Medicines, most often prescribed first (the latest dose/times/days of each). */
  meds: (RxLine & { share: number })[];
  /** Recommendation lines the doctor wrote at least twice for this diagnosis. */
  planLines: string[];
  /** Usual days to the next visit (median), when the doctor set one. */
  nextDays: number | null;
}

/** Matching key of a diagnosis wording: Latin/Cyrillic folded, punctuation and the ICD code prefix dropped. */
export function dxKey(text: string): string {
  return searchText(text.replace(/^\s*[A-ZА-Я]\d{2}(\.\d{1,2})?\s*[-–—:.]?\s*/u, "")).replace(/[.,%/]+/g, " ").replace(/\s+/g, " ").trim();
}

const words = (k: string) => k.split(" ").filter((w) => w.length >= 3);

/** Similarity of two diagnosis keys (0..1): exact = 1, otherwise shared words (prefix match for Uzbek suffixes). */
export function dxSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const wa = words(a);
  const wb = words(b);
  if (!wa.length || !wb.length) return 0;
  const hit = (w: string, list: string[]) => list.some((x) => x === w || (w.length >= 5 && x.length >= 5 && (x.startsWith(w.slice(0, 5)) || w.startsWith(x.slice(0, 5)))));
  const ab = wa.filter((w) => hit(w, wb)).length / wa.length;
  const ba = wb.filter((w) => hit(w, wa)).length / wb.length;
  return Math.min(ab, ba);
}

/** The knowledge entries for the diagnosis lines on the sheet (best match per line, at least 0.6 alike). */
export function knowledgeFor(dxText: string, kb: DxKnowledge[]): DxKnowledge[] {
  const lines = dxText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length >= 2);
  const out: DxKnowledge[] = [];
  for (const line of lines) {
    const k = dxKey(line);
    let best: DxKnowledge | null = null;
    let score = 0;
    for (const e of kb) {
      const s = dxSimilarity(k, dxKey(e.dx));
      if (s > score || (s === score && best && e.uses > best.uses)) {
        best = e;
        score = s;
      }
    }
    if (best && score >= 0.6 && !out.includes(best)) out.push(best);
  }
  return out;
}

/** The same medicine and strength however it was spelled ("Конкор 5 мг" = "Konkor 5mg"). */
export const drugKey = (r: { drug: string }) => medicineIdentity({ name: r.drug });

/** Medicines for the diagnoses on the sheet, without the ones already prescribed today; each medicine once. */
export function suggestedMeds(found: DxKnowledge[], already: { drug: string }[], max = 8): (RxLine & { share: number; forDx: string })[] {
  const have = new Set(already.map(drugKey));
  const out: (RxLine & { share: number; forDx: string })[] = [];
  for (const e of found)
    for (const m of e.meds) {
      const k = drugKey(m);
      if (have.has(k)) continue;
      have.add(k);
      out.push({ ...m, forDx: e.dx });
    }
  return out.sort((a, b) => b.share - a.share).slice(0, max);
}

/** Lines of `add` not yet in `text` (case-insensitive), appended one per line. */
export function appendLines(text: string, add: string[]): string {
  const cur = text.replace(/\s+$/, "");
  const have = new Set(cur.split(/\r?\n/).map((l) => searchText(l)));
  const fresh = add.filter((l) => l.trim() && !have.has(searchText(l)));
  if (!fresh.length) return text;
  return [cur, ...fresh].filter(Boolean).join("\n");
}

/** Builds the knowledge base from the doctor's own signed visits (newest first). */
export function buildKnowledge(
  visits: { dx: string[]; plan: string; nextDays: number | null; meds: RxLine[] }[],
  opts: { maxDx?: number; maxMeds?: number; minPlanUses?: number } = {},
): DxKnowledge[] {
  const maxDx = opts.maxDx ?? 60;
  const maxMeds = opts.maxMeds ?? 8;
  const minPlan = opts.minPlanUses ?? 2;
  const by = new Map<string, { dx: string; uses: number; meds: Map<string, { line: RxLine; n: number }>; plan: Map<string, { line: string; n: number }>; next: number[] }>();
  for (const v of visits) {
    const keys = new Set<string>();
    for (const d of v.dx) {
      const k = dxKey(d);
      if (!k || keys.has(k)) continue;
      keys.add(k);
      let e = by.get(k);
      if (!e) by.set(k, (e = { dx: d.trim(), uses: 0, meds: new Map(), plan: new Map(), next: [] }));
      e.uses += 1;
      for (const m of v.meds) {
        const mk = drugKey(m);
        if (!mk) continue;
        const cur = e.meds.get(mk);
        // Newest visit first: the first occurrence keeps the latest dose/times/days.
        if (cur) cur.n += 1;
        else e.meds.set(mk, { line: m, n: 1 });
      }
      for (const raw of v.plan.split(/\r?\n/)) {
        const line = raw.trim().replace(/^[-•*\d.)\s]+/, "").trim();
        if (line.length < 4 || line.length > 300) continue;
        const pk = searchText(line);
        const cur = e.plan.get(pk);
        if (cur) cur.n += 1;
        else e.plan.set(pk, { line, n: 1 });
      }
      if (v.nextDays && v.nextDays > 0 && v.nextDays <= 400) e.next.push(v.nextDays);
    }
  }
  return [...by.values()]
    .sort((a, b) => b.uses - a.uses)
    .slice(0, maxDx)
    .map((e) => {
      const next = [...e.next].sort((a, b) => a - b);
      return {
        dx: e.dx,
        uses: e.uses,
        meds: [...e.meds.values()]
          .sort((a, b) => b.n - a.n)
          .slice(0, maxMeds)
          .map((m) => ({ ...m.line, share: Math.round((m.n / e.uses) * 100) / 100 })),
        planLines: [...e.plan.values()]
          .filter((p) => p.n >= minPlan)
          .sort((a, b) => b.n - a.n)
          .slice(0, 8)
          .map((p) => p.line),
        nextDays: next.length ? next[Math.floor((next.length - 1) / 2)]! : null,
      };
    });
}

/** The doctor's most prescribed medicines overall (one-click list), latest parameters of each. */
export function favoriteMeds(visits: { meds: RxLine[] }[], max = 12, minUses = 2): (RxLine & { uses: number })[] {
  const m = new Map<string, { line: RxLine; n: number }>();
  for (const v of visits)
    for (const r of v.meds) {
      const k = drugKey(r);
      if (!k) continue;
      const cur = m.get(k);
      if (cur) cur.n += 1;
      else m.set(k, { line: r, n: 1 });
    }
  return [...m.values()]
    .filter((x) => x.n >= minUses)
    .sort((a, b) => b.n - a.n)
    .slice(0, max)
    .map((x) => ({ ...x.line, uses: x.n }));
}
