/**
 * The clinic's medicine catalog: forms and search helpers shared by the server
 * and the prescription form. ITop Med ships no medicines, doses or interactions
 * of its own - every entry is written by the clinic's doctors or pharmacist.
 */

export const MEDICINE_FORMS = ["tablet", "capsule", "syrup", "suspension", "drops", "injection", "infusion", "ointment", "cream", "gel", "spray", "inhaler", "powder", "suppository", "patch", "solution", "other"] as const;
export type MedicineForm = (typeof MEDICINE_FORMS)[number];

/** Usual route of a form, offered as the default "how to take" (the doctor changes it). */
export const FORM_ROUTE_KEY: Partial<Record<MedicineForm, "oral" | "injection" | "topical" | "inhaled" | "rectal" | "drops">> = {
  tablet: "oral",
  capsule: "oral",
  syrup: "oral",
  suspension: "oral",
  powder: "oral",
  solution: "oral",
  injection: "injection",
  infusion: "injection",
  ointment: "topical",
  cream: "topical",
  gel: "topical",
  patch: "topical",
  spray: "inhaled",
  inhaler: "inhaled",
  suppository: "rectal",
  drops: "drops",
};

import { searchText } from "./search-text";

export { searchText };

/** The stored search key of an entry (name, strength, INN, group, manufacturer). */
export function medicineSearchKey(m: { name: string; strength?: string | null; inn?: string | null; drugGroup?: string | null; manufacturer?: string | null }): string {
  return searchText([m.name, m.strength, m.inn, m.drugGroup, m.manufacturer].filter(Boolean).join(" ")).slice(0, 600);
}

/**
 * Text cut into words and numbers, so that spacing and the decimal sign do not matter:
 * "2,5мг" = "2.5 mg", "4 mg/10 mg" = 4, mg, 10, mg.
 */
export function medicineTokens(text: string): string[] {
  return (searchText(text).match(/\d+(?:[.,]\d+)?|[a-z]+|%/g) ?? []).map((x) => (/^\d/.test(x) ? String(Number(x.replace(",", "."))) : x));
}

// Words that do not tell one medicine from another: "mg" is what a bare number means, "Tab." is the form.
const SILENT = new Set(["mg", "tab", "tabl", "tabletka"]);

/** The words to look for; every one must be found. */
function queryWords(query: string): string[] {
  const all = medicineTokens(query);
  const words = all.filter((w) => !SILENT.has(w));
  return (words.length ? words : all).slice(0, 8);
}
export { queryWords as medicineQueryWords };

/**
 * One medicine in one strength, however it was written: "Конкор 5 мг", "Konkor 5mg" and
 * "konkor" with the strength "5" are the same; "Amlessa 4/5" and "Amlessa 4/10" are not.
 */
export function medicineIdentity(m: { name: string; strength?: string | null }): string {
  const all = medicineTokens(medicineLabel(m));
  // "mg" is dropped only where it is the only unit: "30 mg/ml" is not "30 ml".
  const plain = !all.some((w) => /^(?:ml|g|l|mkg|me|iu|ed|doza|dose|%)$/.test(w));
  return all.filter((w) => !SILENT.has(w) || (w === "mg" && !plain)).join(" ");
}

type Written = { name: string; strength?: string | null; form: string };

/** The same medicine already written? A different form (ampoule and tablet) is another medicine; "other" says nothing. */
export function sameMedicine(a: Written, b: Written): boolean {
  return (a.form === b.form || a.form === "other" || b.form === "other") && medicineIdentity(a) === medicineIdentity(b);
}

/** Entries written more than once, as groups of two and more. */
export function duplicateMedicines<T extends Written>(items: T[]): T[][] {
  const by = new Map<string, T[]>();
  for (const m of items) {
    const k = medicineIdentity(m);
    by.set(k, [...(by.get(k) ?? []), m]);
  }
  return [...by.values()]
    .flatMap((g) => {
      const forms = [...new Set(g.map((m) => m.form).filter((f) => f !== "other"))];
      // Tablets and ampoules under one name: each form by itself, an unclear one is left alone.
      return forms.length <= 1 ? [g] : forms.map((f) => g.filter((m) => m.form === f));
    })
    .filter((g) => g.length > 1);
}

/** How well an entry matches the typed words: higher is better, 0 = no match. Every word must match. */
export function matchScore(query: string, m: { name: string; inn?: string | null; key: string; usageCount?: number }): number {
  const words = queryWords(query);
  if (!words.length) return 0;
  const name = medicineTokens(m.name);
  const inn = medicineTokens(m.inn ?? "");
  const key = medicineTokens(m.key);
  let score = 0;
  for (const w of words) {
    if (/^\d/.test(w)) {
      // A number is a strength: the exact one first, then those that begin with it.
      if (key.includes(w)) score += 40;
      else if (key.some((x) => x.startsWith(w))) score += 30;
      else return 0;
    } else if (name[0]?.startsWith(w)) score += 100;
    else if (name.some((x) => x.startsWith(w))) score += 70;
    else if (inn.some((x) => x.startsWith(w))) score += 60;
    else if (key.some((x) => x.includes(w))) score += 30;
    else return 0;
  }
  return score + Math.min(m.usageCount ?? 0, 50) / 10;
}

const trigrams = (w: string) => new Set([...`  ${w} `].map((_, i, a) => a.slice(i, i + 3).join("")).filter((x) => x.length === 3));

/** The whole base searched in the browser (every strength of a name together); a small typo still finds it. */
export function findMedicines<T extends { name: string; strength: string | null; inn: string | null; drugGroup: string | null; manufacturer: string | null; usageCount: number }>(items: T[], query: string, take = 30, fuzzy = true): T[] {
  let hits = items.map((m) => ({ m, s: matchScore(query, { name: m.name, inn: m.inn, key: medicineSearchKey(m), usageCount: m.usageCount }) })).filter((x) => x.s > 0);
  const word = queryWords(query).find((w) => /^[a-z]{4,}$/.test(w));
  if (!hits.length && fuzzy && word) {
    const q = trigrams(word);
    hits = items
      .map((m) => ({ m, s: Math.max(0, ...medicineTokens(`${m.name} ${m.inn ?? ""}`).map((x) => [...trigrams(x)].filter((g) => q.has(g)).length / q.size)) }))
      .filter((x) => x.s >= 0.45);
  }
  return hits
    .sort((a, b) => b.s - a.s || medicineLabel(a.m).localeCompare(medicineLabel(b.m), undefined, { numeric: true }))
    .slice(0, take)
    .map((x) => x.m);
}

/**
 * A base entry as a line of the quick writing field, in the doctor's own shorthand, with the usual
 * dose, hours and days if the clinic keeps them: "Tab. Amlessa 4/10 mg 1 tabletka 8:00 30 kun".
 */
export function medicineQuickLine(m: MedicineOption): string {
  const label = medicineLabel(m);
  const cyr = /[а-яё]/i.test(label);
  const dose = m.defaultDose ?? (m.form === "capsule" ? (cyr ? "1 капс" : "1 kaps") : "");
  return [
    m.form === "tablet" ? (cyr ? "Таб." : "Tab.") : "",
    label,
    dose,
    m.defaultTimes?.split(/,\s*/).map((x) => x.replace(/^0/, "")).join("-") ?? "",
    m.defaultDays ? `${m.defaultDays} ${cyr ? "кун" : "kun"}` : "",
  ].filter(Boolean).join(" ");
}

/**
 * Splits "Bisoprolol 5 mg" into the name and the strength. A trailing amount
 * with a unit is the strength; otherwise everything is the name.
 */
export function splitStrength(text: string): { name: string; strength: string | null } {
  const t = text.trim().replace(/\s+/g, " ");
  const m = /^(.*?\S)\s+(\d+(?:[.,]\d+)?(?:\s*[/+]\s*\d+(?:[.,]\d+)?)*\s*(?:mg|mkg|mcg|µg|g|ml|%|me|iu|ед|мг|мкг|г|мл|tb|таб)(?:\s*\/\s*(?:ml|мл|doza|доза|dose|sutka))?\.?)$/i.exec(t);
  return m ? { name: m[1]!, strength: m[2]! } : { name: t, strength: null };
}

/** "Konkor 5 mg" - the line printed in a prescription. */
export function medicineLabel(m: { name: string; strength?: string | null }): string {
  return [m.name, m.strength].filter(Boolean).join(" ");
}

/** What the prescription form receives for one catalog entry. */
export interface MedicineOption {
  id: string;
  name: string;
  strength: string | null;
  inn: string | null;
  form: string;
  drugGroup: string | null;
  manufacturer: string | null;
  defaultDose: string | null;
  defaultFrequency: string | null;
  defaultRoute: string | null;
  defaultTimes: string | null;
  defaultDays: number | null;
  instructions: string | null;
  hasPhoto: boolean;
  usageCount: number;
}
