/**
 * Uzbek Latin ↔ Cyrillic, so one paper is written in one script: a Cyrillic
 * blank prints "Бемор: Синовов Учинчи", not "Бемор: Sinovov Uchinchi".
 * Rules of the official alphabets (sh/ch/oʻ/gʻ/yo/yu/ya, e → э at the start of a
 * word, the tutuq belgisi ʼ → ъ). Abbreviations written in capitals (TSH, HIV,
 * IgG…) and anything already in the other script stay as they are.
 */

const L2C_PAIRS: [string, string][] = [
  ["sh", "ш"],
  ["ch", "ч"],
  ["yo", "ё"],
  ["yu", "ю"],
  ["ya", "я"],
  ["ye", "е"],
];
const L2C: Record<string, string> = {
  a: "а", b: "б", d: "д", e: "е", f: "ф", g: "г", h: "ҳ", i: "и", j: "ж", k: "к", l: "л", m: "м", n: "н", o: "о", p: "п", q: "қ", r: "р", s: "с", t: "т", u: "у", v: "в", x: "х", y: "й", z: "з", c: "с", w: "в",
};
const APOS = /['`ʻʼ‘’]/;
const VOWELS = new Set("aeiouаеиоуэўёюя".split(""));

function withCase(src: string, out: string): string {
  if (src === src.toLowerCase()) return out;
  // "Sh" → "Ш", "SH" → "Ш": the first letter decides.
  return out.charAt(0).toUpperCase() + out.slice(1);
}

/** One word (letters and apostrophes) from Latin to Cyrillic. */
function wordToCyrillic(w: string): string {
  // Capital abbreviations (TSH, HIV, ALT) and immunoglobulin classes stay Latin.
  if (/^[A-Z0-9]{2,}$/.test(w.replace(APOS, "")) || /^Ig[AMGE]$/.test(w)) return w;
  let out = "";
  for (let i = 0; i < w.length; i++) {
    const ch = w[i]!;
    const lo = ch.toLowerCase();
    const next = w[i + 1] ?? "";
    // oʻ / gʻ
    if ((lo === "o" || lo === "g") && APOS.test(next)) {
      out += withCase(ch, lo === "o" ? "ў" : "ғ");
      i++;
      continue;
    }
    if (APOS.test(ch)) {
      out += "ъ";
      continue;
    }
    // "yoʻl" is й + ў, not ё.
    const pair = APOS.test(w[i + 2] ?? "") && next.toLowerCase() === "o" ? undefined : L2C_PAIRS.find(([l]) => lo + next.toLowerCase() === l);
    if (pair) {
      out += withCase(ch, pair[1]);
      i++;
      continue;
    }
    if (lo === "e" && (i === 0 || VOWELS.has((w[i - 1] ?? "").toLowerCase()))) {
      out += withCase(ch, "э");
      continue;
    }
    const c = L2C[lo];
    out += c ? withCase(ch, c) : ch;
  }
  return out;
}

const C2L: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", ғ: "gʻ", д: "d", е: "e", ё: "yo", ж: "j", з: "z", и: "i", й: "y", к: "k", қ: "q", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ў: "oʻ", ф: "f", х: "x", ҳ: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sh", ъ: "ʼ", ы: "i", ь: "", э: "e", ю: "yu", я: "ya",
};

function wordToLatin(w: string): string {
  let out = "";
  for (let i = 0; i < w.length; i++) {
    const ch = w[i]!;
    const lo = ch.toLowerCase();
    let l = C2L[lo];
    if (l === undefined) {
      out += ch;
      continue;
    }
    // е after a consonant is "e", at the start of a word or after a vowel "ye".
    if (lo === "е" && (i === 0 || VOWELS.has((w[i - 1] ?? "").toLowerCase()))) l = "ye";
    out += ch === lo ? l : l.charAt(0).toUpperCase() + l.slice(1);
  }
  return out;
}

const WORD = /[\p{L}'`ʻʼ‘’]+/gu;

/** Uzbek text to Cyrillic (Cyrillic parts and capital abbreviations kept). */
export function toUzCyrillic(text: string): string {
  return text.replace(WORD, (w) => (/\p{Script=Latin}/u.test(w) ? wordToCyrillic(w) : w));
}

/** Uzbek text to Latin (Latin parts kept). */
export function toUzLatin(text: string): string {
  return text.replace(/[\p{L}]+/gu, (w) => (/\p{Script=Cyrillic}/u.test(w) ? wordToLatin(w) : w));
}

/** Which script most letters of the text are in (null for no letters). */
export function dominantScript(raw: string): "cyrl" | "latn" | null {
  // Placeholders ({{patient.fullName}}) are code, not the blank's language.
  const text = raw.replace(/\{\{[^}]*\}\}/g, " ");
  const cyr = (text.match(/\p{Script=Cyrillic}/gu) ?? []).length;
  const lat = (text.match(/\p{Script=Latin}/gu) ?? []).length;
  if (!cyr && !lat) return null;
  return cyr > lat ? "cyrl" : "latn";
}

/**
 * The language a paper is printed in: the clinic's own blank decides the Uzbek
 * script (a Cyrillic Word blank → uz-Cyrl even when the screen is in Latin);
 * Russian and English screens keep their language.
 */
export function paperLocale<L extends string>(uiLocale: L, blankText: string): L | "uz-Cyrl" | "uz-Latn" {
  const s = dominantScript(blankText);
  if (uiLocale === "uz-Latn" && s === "cyrl") return "uz-Cyrl";
  if (uiLocale === "uz-Cyrl" && s === "latn") return "uz-Latn";
  return uiLocale;
}

/** A name or address in the paper's Uzbek script (other languages: unchanged). */
export function inScript(locale: string, text: string): string {
  if (locale === "uz-Cyrl") return toUzCyrillic(text);
  if (locale === "uz-Latn") return toUzLatin(text);
  return text;
}
