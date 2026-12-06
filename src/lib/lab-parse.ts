/**
 * Reads lab results out of the text of a lab report (copied from a PDF or Word
 * file, or from a phone camera's "copy text"), in Russian, Uzbek (Latin or
 * Cyrillic) or English, and finds the value of each ordered analyte:
 *
 *   "Гемоглобин (HGB)   135   г/л   120-160"  →  Haemoglobin = 135
 *   "ALT 52 U/l"                              →  ALT = 52
 *   "HBsAg ... отрицательно"                  →  0 (for "0 neg · 1 pos" analytes)
 *
 * Nothing is saved by this: the values only fill the result form, and the lab
 * checks them before saving. Works without any network service.
 */
import { searchText } from "./search-text";

export interface ParseAnalyte {
  key: string;
  name: string;
  unit: string;
}
export interface ParsedValue {
  key: string;
  value: string;
  /** The report line the value was taken from (shown to the person checking). */
  line: string;
}

/** Common names of the same analyte in the report languages (abbreviations included). */
const SYNONYMS: string[][] = [
  ["wbc", "лейкоциты", "лейкоцитов", "leykotsitlar", "leykotsit", "white blood cells", "leukocytes"],
  ["rbc", "эритроциты", "eritrotsitlar", "eritrotsit", "red blood cells", "erythrocytes"],
  ["hgb", "hb", "гемоглобин", "gemoglobin", "haemoglobin", "hemoglobin"],
  ["hct", "гематокрит", "gematokrit", "haematocrit", "hematocrit"],
  ["plt", "тромбоциты", "trombotsitlar", "trombotsit", "platelets"],
  ["mcv"], ["mch"], ["mchc"], ["mpv"], ["pdw"], ["pct", "тромбокрит"], ["rdw-cv", "rdw"], ["rdw-sd"],
  ["esr", "соэ", "echt", "эчт", "скорость оседания эритроцитов"],
  ["neu%", "нейтрофилы %", "neytrofillar %", "neutrophils %"], ["lym%", "лимфоциты %", "limfotsitlar %", "lymphocytes %"],
  ["mon%", "моноциты %", "monotsitlar %", "monocytes %"], ["eos%", "эозинофилы %", "eozinofillar %", "eosinophils %"], ["bas%", "базофилы %", "bazofillar %", "basophils %"],
  ["alt", "алт", "алат", "alat", "аланинаминотрансфераза", "alaninaminotransferaza", "alanine aminotransferase"],
  ["ast", "аст", "асат", "asat", "аспартатаминотрансфераза", "aspartataminotransferaza", "aspartate aminotransferase"],
  ["ggt", "ггт", "ггтп", "гамма-гт", "gamma-gt"],
  ["alp", "щф", "щелочная фосфатаза", "ishqoriy fosfataza", "alkaline phosphatase"],
  ["ldh", "лдг", "ldg", "лактатдегидрогеназа"],
  ["glu", "глюкоза", "glyukoza", "glucose", "сахар крови"],
  ["chol", "холестерин общий", "общий холестерин", "umumiy xolesterin", "total cholesterol"],
  ["hdl", "лпвп", "холестерин лпвп", "yuzlp"], ["ldl", "лпнп", "холестерин лпнп", "pzlp"], ["vldl", "лпонп", "холестерин лпонп", "jpzlp"],
  ["tg", "триглицериды", "triglitseridlar", "triglycerides"],
  ["crea", "креатинин", "kreatinin", "creatinine"],
  ["urea", "мочевина", "mochevina"],
  ["ua", "мочевая кислота", "siydik kislotasi", "uric acid"],
  ["tbil", "билирубин общий", "общий билирубин", "bilirubin umumiy", "bilirubin total", "total bilirubin"],
  ["dbil", "билирубин прямой", "прямой билирубин", "bilirubin bogʻlangan", "direct bilirubin", "bilirubin direct"],
  ["ibil", "билирубин непрямой", "непрямой билирубин", "bilirubin erkin", "indirect bilirubin", "bilirubin indirect"],
  ["tp", "общий белок", "белок общий", "umumiy oqsil", "total protein"],
  ["alb", "альбумин", "albumin"],
  ["crp", "срб", "с-реактивный белок", "c-reaktiv oqsil", "c-reactive protein"],
  ["hba1c", "гликированный гемоглобин", "glikirlangan gemoglobin"],
  ["tsh", "ттг", "ttg", "тиреотропный гормон"], ["ft4", "т4 свободный", "свободный т4", "erkin t4", "free t4"], ["ft3", "т3 свободный", "свободный т3", "erkin t3", "free t3"],
  ["inr", "мно", "xnm"], ["pti", "пти"], ["aptt", "ачтв", "aqtv"], ["pt", "протромбиновое время", "protrombin vaqti"], ["fib", "фибриноген", "fibrinogen"],
  ["fe", "железо", "temir", "iron"], ["k", "калий", "kaliy", "potassium"], ["na", "натрий", "natriy", "sodium"], ["cl", "хлор", "xlor", "chloride"],
  ["ca", "кальций общий", "общий кальций", "umumiy kalsiy", "total calcium"], ["mg", "магний", "magniy", "magnesium"],
];

const NEGATIVE = ["отрицательно", "отрицательный", "отр", "не обнаружено", "не обнаружен", "manfiy", "topilmadi", "negative", "neg", "not detected"].map(searchText);
const POSITIVE = ["положительно", "положительный", "пол", "обнаружено", "обнаружен", "musbat", "positive", "pos", "detected"].map(searchText);

/** The names an analyte may be written under in a report. */
function aliasesOf(name: string): string[] {
  const out = new Set<string>();
  const add = (s: string) => {
    const k = searchText(s);
    if (k.length >= 2) out.add(k);
  };
  add(name.replace(/\([^)]*\)/g, " "));
  for (const m of name.matchAll(/\(([^)]*)\)/g)) for (const part of m[1]!.split(/[,;/]/)) add(part);
  add(name);
  const own = [...out];
  for (const group of SYNONYMS) {
    const keys = group.map(searchText);
    if (keys.some((k) => own.includes(k))) keys.forEach((k) => out.add(k));
  }
  return [...out];
}

const NUM = /^[<>≤≥]?\d+(?:[.,]\d+)?$/;

function similarity(a: string, b: string): number {
  if (a === b) return 1;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i / Math.max(a.length, b.length);
}

interface Hit {
  key: string;
  line: number;
  score: number;
  value: string;
}

/** Best match of one alias in one line: score and the value after it. */
function matchLine(tokens: { raw: string; key: string }[], alias: string, qualitative: boolean): { score: number; value: string } | null {
  const words = alias.split(" ").filter(Boolean);
  let best: { score: number; value: string } | null = null;
  for (let i = 0; i + words.length <= tokens.length; i++) {
    let sum = 0;
    for (let w = 0; w < words.length; w++) {
      const tk = tokens[i + w]!.key;
      const aw = words[w]!;
      // Short words (ALT, K, Hb) must be exact; longer ones may differ in their ending.
      const s = aw.length <= 3 ? (tk === aw ? 1 : 0) : similarity(tk, aw);
      if (s < 0.8) {
        sum = -1;
        break;
      }
      sum += s;
    }
    if (sum < 0) continue;
    const score = sum / words.length + Math.min(alias.length, 30) / 100; // longer names win ties ("холестерин лпвп" over "холестерин")
    let value: string | null = null;
    for (let j = i + words.length; j < tokens.length && value === null; j++) {
      const raw = tokens[j]!.raw.replace(/[*↑↓HLhl]+$/, "");
      if (NUM.test(raw)) value = raw.replace(/^[<>≤≥]/, "").replace(",", ".");
      else if (qualitative) {
        const k = tokens[j]!.key;
        // "не обнаружено" / "not detected": a negation before a positive word.
        if ((k === "ne" || k === "not") && POSITIVE.includes(tokens[j + 1]?.key ?? "")) value = "0";
        else if (NEGATIVE.includes(k)) value = "0";
        else if (POSITIVE.includes(k)) value = "1";
      }
    }
    if (value !== null && (!best || score > best.score)) best = { score, value };
  }
  return best;
}

export function parseLabReport(text: string, analytes: ParseAnalyte[]): ParsedValue[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const tokenized = lines.map((l) =>
    l
      .replace(/(\d)\s*[-–—]\s*(\d)/g, "$1 - $2") // "3,9-6,1" is a range, not a negative number
      .split(/[\s|:;\t]+/)
      // "Anti-HCV", "CA 15-3": the parts are separate words (as the names are matched word by word).
      .flatMap((w) => w.split(/(?<=[\p{L}\d])[-‐–](?=[\p{L}\d])/u))
      .filter(Boolean)
      .map((raw) => ({ raw: raw.replace(/^[(]+|[),]+$/g, ""), key: searchText(raw).replace(/\s+/g, "") }))
      .filter((t) => t.raw),
  );

  const hits: Hit[] = [];
  for (const a of analytes) {
    const qualitative = /0\D+1/.test(a.unit) || /0\s*=/.test(a.unit);
    for (const alias of aliasesOf(a.name)) {
      tokenized.forEach((tokens, line) => {
        const m = matchLine(tokens, alias, qualitative);
        if (m) hits.push({ key: a.key, line, score: m.score, value: m.value });
      });
    }
  }
  // Best matches first; one value per analyte and one analyte per line.
  hits.sort((x, y) => y.score - x.score);
  const usedKey = new Set<string>();
  const usedLine = new Set<number>();
  const out: ParsedValue[] = [];
  for (const h of hits) {
    if (usedKey.has(h.key) || usedLine.has(h.line)) continue;
    usedKey.add(h.key);
    usedLine.add(h.line);
    out.push({ key: h.key, value: h.value, line: lines[h.line]! });
  }
  return out;
}
