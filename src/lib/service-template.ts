/**
 * Which of the clinic's diagnostic templates (forms) belongs to a paid service, so
 * the doctor clicks "EhoKG" and the echo form opens ready. A template bound to the
 * service wins; otherwise the words of the service name are matched against the
 * template names ("Qalqonsimon bez UTT" → "UTT: qalqonsimon bez"). When the
 * template exists for women and for men, the patient's sex decides.
 */
export interface MatchTemplate {
  id: string;
  name: string;
  serviceId: string | null;
}

const WOMEN = /ayollar|аёллар|женщин/i;
const MEN = /erkaklar|эркаклар|мужчин/i;

/** Words that say nothing about the organ studied. */
const NOISE = new Set(["utt", "uzi", "uzd", "va", "bilan", "umumiy", "a'zolari", "a'zolar", "tizimi", "tekshiruvi", "diagnostika", "+", "-", "–"]);

/**
 * Uzbek Cyrillic letters in Latin, for COMPARING names only (a service written in Latin
 * finds a blank the doctor named in Cyrillic: "Yorg'oq UTT" ~ "УТТ: Ёрғоқ"). Names and
 * clinical text are never changed by it.
 */
const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "j", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "x", ц: "ts", ч: "ch", ш: "sh", щ: "sh", ъ: "'", ы: "i", ь: "", э: "e", ю: "yu", я: "ya", ў: "o'", қ: "q", ғ: "g'", ҳ: "h",
};
// "x" and "h" compared alike: doctors write Хазм and Ҳазм, Хомила and Ҳомила.
const latin = (s: string) => s.replace(/[а-яёўқғҳ]/g, (c) => CYR[c] ?? c).replace(/x/g, "h");

export function nameWords(s: string): string[] {
  return latin(s.toLowerCase())
    .replace(/[ʻʼ’‘`´]/g, "'")
    .replace(/[(),.:;/]/g, " ")
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ""))
    .filter((w) => w.length >= 3 && !NOISE.has(w));
}

export function templatesForService<T extends MatchTemplate>(service: { id: string; name: string }, templates: T[], sex?: "MALE" | "FEMALE" | string | null): T[] {
  let found = templates.filter((t) => t.serviceId === service.id);
  if (!found.length) found = byWords(nameWords(service.name.replace(/\([^)]*\)/g, " ")), templates);
  // Words in brackets are details ("… (jigar, o't pufagi, …)"); used only when the main name finds nothing.
  if (!found.length) found = byWords(nameWords(service.name), templates);
  if (found.length > 1 && (sex === "MALE" || sex === "FEMALE")) {
    // Latin or Cyrillic names ("… (ayollar)" / "… (аёллар)").
    const own = sex === "FEMALE" ? WOMEN : MEN;
    const other = sex === "FEMALE" ? MEN : WOMEN;
    const kept = found.filter((t) => !other.test(t.name));
    if (kept.length) found = kept.some((t) => own.test(t.name)) ? kept.filter((t) => own.test(t.name)) : kept;
  }
  return found;
}

/** The templates sharing the most words with the service name (a word matches its own start: "pufagi" ~ "pufak…"). */
function byWords<T extends MatchTemplate>(words: string[], templates: T[]): T[] {
  if (!words.length) return [];
  const scored = templates
    .map((t) => {
      const tw = nameWords(t.name);
      const score = words.filter((w) => tw.some((x) => x === w || (w.length >= 5 && (x.startsWith(w.slice(0, 6)) || w.startsWith(x.slice(0, 6)))))).length;
      return { t, score };
    })
    .filter((x) => x.score > 0);
  const best = Math.max(0, ...scored.map((x) => x.score));
  return scored.filter((x) => x.score === best).map((x) => x.t);
}
