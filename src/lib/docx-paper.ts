import { unzipSync, strFromU8 } from "fflate";
import { toUzLatin } from "./uz-script";

/**
 * Reads a doctor's own Word paper (.docx) into plain lines and finds in it what a visit sheet needs:
 * the patient's name and birth year, the paper's date and the sections the paper names (complaints,
 * history, examination, diagnoses, recommendations). Pure: no I/O, unit-tested with synthetic files.
 * Headings are recognised in Uzbek Cyrillic and Latin and in Russian; text without a heading stays in
 * the full text, which is always kept as written.
 */

export type ImportField = "complaints" | "history" | "examination" | "dxPrimary" | "dxSecondary" | "dxComplication" | "plan";

export interface ParsedPaper {
  title: string;
  /** "YYYY-MM-DD" when the paper states a date. */
  date: string | null;
  name: { lastName: string; firstName: string; middleName: string } | null;
  birthYear: number | null;
  sections: Record<ImportField, string>;
  text: string;
}

const MAX_XML = 20 * 1024 * 1024;
const NL = String.fromCharCode(10);
const TAB = String.fromCharCode(9);
/** A run's text, a tab, a line break, or a table cell's end (already a tab). */
const TOKENS = new RegExp(String.raw`<w:t(?:\s[^>]*)?>([^<]*)</w:t>|<w:tab/>|<w:br[^>]*/>|\t`, "g");
const ROW = new RegExp(String.raw`<w:tr\b[\s\S]*?</w:tr>`, "g");
const CELL = new RegExp(String.raw`<w:tc\b[\s\S]*?</w:tc>`, "g");
const PARA_END = "</w:p>";
const TRAILING_TABS = new RegExp(String.raw`\t+$`);
const SPACES = new RegExp(String.raw`[ \xa0]+`, "g");

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

/** The document's paragraphs (tables row by row, cells separated by a tab), or null for a file that is not a .docx. */
export function docxLines(bytes: Uint8Array): string[] | null {
  let xml: string;
  try {
    const files = unzipSync(bytes, { filter: (f) => f.name === "word/document.xml" && f.originalSize <= MAX_XML });
    const doc = files["word/document.xml"];
    if (!doc) return null;
    xml = strFromU8(doc);
  } catch {
    return null;
  }
  // A table row becomes one line: its cells' text separated by tabs (a cell's paragraphs by spaces).
  const body = xml.replace(ROW, (row) => {
    const cells = [...row.matchAll(CELL)].map((c) =>
      c[0]
        .split(PARA_END)
        .map((p) => [...p.matchAll(TOKENS)].map((m) => m[1] ?? " ").join("").trim())
        .filter(Boolean)
        .join(" "),
    );
    return `<w:p><w:r><w:t>${cells.join(TAB)}</w:t></w:r></w:p>`;
  });
  const lines: string[] = [];
  for (const p of body.split(PARA_END)) {
    let text = "";
    for (const m of p.matchAll(TOKENS)) text += m[1] !== undefined ? m[1] : m[0].startsWith("<w:br") ? NL : TAB;
    for (const l of decode(text).split(NL)) lines.push(l.replace(TRAILING_TABS, "").replace(SPACES, " ").trimEnd());
  }
  // No empty runs of more than one line; no leading/trailing blank lines.
  const out: string[] = [];
  for (const l of lines) if (l.trim() || (out.length && out[out.length - 1]!.trim())) out.push(l.trim() ? l : "");
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out;
}

/** Heading words (lower case, any script) that open a section; "examination" also opens on the usual first words. */
const HEADINGS: [ImportField | "patient" | "date" | "doctor", RegExp][] = [
  ["patient", /^(бемор|bemor|пациент|ф\.?\s?и\.?\s?[шо]\.?|f\.?\s?i\.?\s?sh\.?)(?!\p{L})/u],
  ["date", /^(сана|sana|дата|кўрик санаси|ko'rik sanasi)(?!\p{L})/u],
  ["doctor", /^(врач|shifokor|шифокор|doktor|доктор)(?!\p{L})/u],
  ["complaints", /^(шикоят(и|лари)?|shikoyat(i|lari)?|жалоб[ыа]?)(?!\p{L})/u],
  ["history", /^(анамнез|anamnez|касаллик тарихи|kasallik tarixi|anamnesis)/u],
  ["examination", /^(объектив|ob['ʼ]?yektiv|ob['ʼ]?ektiv|кўрик|ko['ʼ]?rik(da)?|status|умумий аҳволи|umumiy ahvoli|общее состояние)/u],
  ["dxComplication", /^(асорат(и|лари)?|asorat(i|lari)?|осложнени[ея])/u],
  ["dxSecondary", /^(ҳамроҳ|хамрох|hamroh|сопутствующ)/u],
  ["dxPrimary", /^(ташхис(и)?|tashxis(i)?|диагноз|асосий ташхис|asosiy tashxis)(?!\p{L})/u],
  ["plan", /^(тавсия(лар)?|tavsiya(lar)?|рекомендаци[ия]|лечение|даволаш|davolash|назначени[ея])/u],
];

const DATE = /\b(0?[1-9]|[12]\d|3[01])[./-](0?[1-9]|1[0-2])[./-]((?:19|20)\d{2}|\d{2})\b/;

function isoDate(m: RegExpExecArray): string | null {
  const d = Number(m[1]);
  const mo = Number(m[2]);
  let y = Number(m[3]);
  if (y < 100) y += y > 50 ? 1900 : 2000;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCMonth() !== mo - 1) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "Синовов Биринчи Намунович, 1962" / "Sinovov B. N., 64 yosh": the name words and the birth year. */
function patientFrom(text: string, paperYear: number | null): Pick<ParsedPaper, "name" | "birthYear"> {
  const year = /\b(19\d{2}|20[0-2]\d)\b/.exec(text);
  const age = /\b(\d{1,3})\s*(ёш|yosh|лет|год|г\.)/i.exec(text);
  const birthYear = year ? Number(year[1]) : age && paperYear ? paperYear - Number(age[1]) : null;
  const words = text
    .replace(/\b(19|20)\d{2}\b.*$/, "")
    .replace(/[,;(].*$/, "")
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}'ʼ‘’`-]/gu, ""))
    .filter((w) => w.length > 1);
  if (words.length < 2) return { name: null, birthYear };
  return { name: { lastName: words[0]!, firstName: words[1]!, middleName: words.slice(2, 4).join(" ") }, birthYear };
}

export function parsePaperLines(lines: string[], fallbackTitle: string): ParsedPaper {
  const sections: Record<ImportField, string[]> = { complaints: [], history: [], examination: [], dxPrimary: [], dxSecondary: [], dxComplication: [], plan: [] };
  let date: string | null = null;
  let patientLine = "";
  let title = "";
  let current: ImportField | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const lower = line.toLowerCase().replace(/^[\d.)\s-]+(?=\p{L})/u, "");
    const hit = HEADINGS.find(([, re]) => re.test(lower));
    const rest = (re: RegExp) => line.replace(/^[\d.)\s-]*/, "").replace(re, "").replace(/^[\s:.\-–—]+/, "").trim();
    if (!title && !hit && /^[\p{Lu}\s'ʼ‘’.-]{6,}$/u.test(line) && !DATE.test(line)) {
      title = line;
      continue;
    }
    if (hit) {
      const [field, re] = hit;
      const after = rest(new RegExp(re.source, "iu"));
      if (field === "patient") {
        // "Бемор: …  Сана: 13.12.2026" on one line.
        const d = DATE.exec(after);
        if (d && !date) date = isoDate(d);
        patientLine = after.replace(/(сана|sana|дата)\s*:.*$/i, "").trim();
        current = null;
        continue;
      }
      if (field === "date") {
        const d = DATE.exec(after);
        if (d && !date) date = isoDate(d);
        current = null;
        continue;
      }
      if (field === "doctor") {
        current = null;
        continue;
      }
      current = field;
      // Examination opened by its usual first words keeps them ("Умумий аҳволи қониқарли").
      const body = field === "examination" && /^(умумий аҳволи|umumiy ahvoli|общее состояние)/.test(lower) ? line : after;
      if (body) sections[field].push(body);
      continue;
    }
    if (!date) {
      const d = DATE.exec(line);
      if (d && /^(сана|sana|дата)|^\d/i.test(lower) && line.length < 40) {
        date = isoDate(d);
        continue;
      }
    }
    if (current) sections[current].push(line);
  }
  if (!date) {
    for (const l of lines) {
      const d = DATE.exec(l);
      if (d && (date = isoDate(d))) break;
    }
  }
  const { name, birthYear } = patientFrom(patientLine, date ? Number(date.slice(0, 4)) : null);
  return {
    title: (title || fallbackTitle).slice(0, 200),
    date,
    name,
    birthYear,
    sections: Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, v.join("\n").slice(0, 20000)])) as Record<ImportField, string>,
    text: lines.join("\n").slice(0, 200000),
  };
}

/** A name for matching: Latin, lower case, without apostrophes, doubled letters or the usual ending variants. */
export function nameKey(s: string): string {
  return toUzLatin(s)
    .toLowerCase()
    .replace(/[ʼ'‘’`]/g, "")
    .replace(/[^a-z]/g, "")
    .replace(/kh/g, "x")
    .replace(/yo/g, "e")
    .replace(/(.)\1+/g, "$1");
}
