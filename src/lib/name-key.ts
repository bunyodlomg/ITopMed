/**
 * One spelling for a person's name, however it was typed: capital or small letters, Latin, Uzbek or
 * Russian Cyrillic ("ҒАНИЕВ" = "Гани́ев" = "G'aniyev"), x/h/kh, q/k/c, o'/u/ў/у, j/dj, yo/ye/e, doubled
 * letters. For finding a person (the desk picks from the matches), never for showing a name.
 * `itm_name_key()` (migration 20261231090000_known_patients) is the SQL twin: change both together.
 */
const CYR: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", ғ: "g", д: "d", е: "e", ё: "yo", ж: "j", з: "z", и: "i", й: "y", к: "k", қ: "q", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ў: "o", ф: "f", х: "x", ҳ: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sh", ъ: "", ы: "i", ь: "", э: "e", ю: "yu", я: "ya",
};

export function personNameKey(input: string): string {
  let out = "";
  for (const ch of input.normalize("NFC").toLocaleLowerCase("ru")) out += CYR[ch] ?? ch;
  return out
    .replace(/['`ʻʼ‘’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/ch/g, "C") // kept apart from "kh" while c becomes k
    .replace(/dj|zh/g, "j")
    .replace(/kh/g, "h")
    .replace(/gh/g, "g")
    .replace(/ph/g, "f")
    .replace(/x/g, "h")
    .replace(/[cq]/g, "k")
    .replace(/C/g, "c")
    .replace(/w/g, "v")
    .replace(/u/g, "o")
    .replace(/yo|ye/g, "e")
    .replace(/iy|yi/g, "i")
    .replace(/(.)\1+/g, "$1")
    .trim();
}

/** The words of a typed name; each must begin some word of the person's name, in any order. */
export function nameWords(input: string): string[] {
  return [...new Set(personNameKey(input).split(" ").filter(Boolean))].slice(0, 6);
}
