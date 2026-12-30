import { nameKey } from "./docx-paper";

/**
 * A doctor's own archive of Word papers: folders by year, month and day, one file per paper named
 * "Surname Name 1962-й  кардиолог куруви.docx". Works out whose paper it is, of which day and of what
 * kind, from the paper and from the file's place in the archive, and lays a stored paper out for the
 * clinic's own blank. Pure: no I/O, unit-tested with synthetic papers.
 */

export interface Person {
  lastName: string;
  firstName: string;
  middleName: string;
  birthYear: number | null;
}
export type PaperSex = "MALE" | "FEMALE" | "UNKNOWN";

const YEAR = /(?<!\d)(19\d{2}|20[0-2]\d)(?!\d)/;
const DAY = /(?<!\d)(0?[1-9]|[12]\d|3[01])\s?[.,/]\s?(0?[1-9]|1[0-2])\s?[.,/]\s?((?:19|20)\d{2})(?!\d)/;
/** "Бемор: ", "1. Умумий маълумотлар: Бемор Ф.И.О – ", "Bemor F.I.Sh.: " */
const PATIENT = /^(?:\d{1,2}[.)]\s*)?(?:умумий маълумотлар|umumiy maʼlumotlar)?[\s:.]*(?:бемор(?:нинг)?|bemor(?:ning)?|пациент)(?!\p{L})[\s:.–—-]*(?:[фf]\s?\.?\s?[иi]\s?\.?\s?(?:[ошo]|sh)(?!\p{L})\.?)?[\s:.–—-]*/iu;
const DOCTOR = /^(?:врач|шифокор|shifokor|доктор|doktor)\s*:/iu;
const DATE_WORD = /(?<!\p{L})(?:сана|sana|дата)(?!\p{L})/iu;
/** Words that name the kind of paper in a file name; they are never part of the patient's name. */
const KIND_WORD = /^(?:кардиолог|kardiolog|умумий|umumiy|эхо|эхокг|экг|утт|узи|хазм|ҳазм|буйрак|бачадон|калконсимон|қалқонсимон|ёрго[кқ]|ёрғоқ|триместр|хомила|ҳомила|ошқозон|ошкозон|юза|копия|нусха)/iu;

const iso = (y: number, m: number, d: number): string | null => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

function personOf(text: string): Person | null {
  const y = YEAR.exec(text);
  const words = (y ? text.slice(0, y.index) : text)
    .replace(new RegExp(`${DATE_WORD.source}.*$`, "iu"), "")
    .split(/[\s.,;:()]+/)
    .map((w) => w.replace(/[^\p{L}'ʼʻ‘’`-]/gu, "").replace(/^-+|-+$/g, ""))
    .filter((w) => w.length > 1);
  const named = words.slice(0, words.findIndex((w) => KIND_WORD.test(w)) === -1 ? words.length : words.findIndex((w) => KIND_WORD.test(w)));
  if (named.length < 2) return null;
  // Without a year nothing says where the name ends: only the surname and the name are taken.
  return { lastName: named[0]!, firstName: named[1]!, middleName: y ? named.slice(2, 4).join(" ") : "", birthYear: y ? Number(y[1]) : null };
}

const patientLineAt = (lines: string[]) => lines.findIndex((l) => PATIENT.test(l.trim()));

/** The patient as the paper itself names them. */
export function personOnPaper(lines: string[]): Person | null {
  const i = patientLineAt(lines);
  return i < 0 ? null : personOf(lines[i]!.trim().replace(PATIENT, ""));
}

const parts = (path: string) => path.split(/[\\/]/).filter(Boolean);

/** The patient as the file is named. */
export function personInFileName(path: string): Person | null {
  return personOf((parts(path).at(-1) ?? "").replace(/\.docx$/i, ""));
}

/** The day whose folder holds the file: ".../2025-йил/03.2025-й/14.03.2025-й/x.docx" (the day folder may say only "14"). */
export function folderDate(path: string): string | null {
  const dirs = parts(path).slice(0, -1);
  const last = dirs.at(-1) ?? "";
  const month = /(?<!\d)(0?[1-9]|1[0-2])[.,]\s?(20\d{2})(?!\d)/.exec(dirs.at(-2) ?? "");
  const full = DAY.exec(last);
  if (full) {
    // A slip in the day folder's own month: the month folder it stands in is right.
    if (month && (Number(full[2]) !== Number(month[1]) || full[3] !== month[2])) return iso(Number(month[2]), Number(month[1]), Number(full[1]));
    return iso(Number(full[3]), Number(full[2]), Number(full[1]));
  }
  const day = /^\s*(0?[1-9]|[12]\d|3[01])(?!\d)/.exec(last);
  return day && month ? iso(Number(month[2]), Number(month[1]), Number(day[1])) : null;
}

const LICENCE_OR_ADDRESS = /litsenziya|лицензия|\bSSV\b|(?<!\p{L})(?:MFY|мфй)(?!\p{L})|[«"“].*[»"”]\s*(?:X\.?K|Х\.?К)/iu;
const letterheadLine = (l: string) => LICENCE_OR_ADDRESS.test(l) || /FinshaID|^\s*\+?[\d\s()-]{9,}$/iu.test(l);

/** The date written on the paper (never the licence's date in the letterhead). */
export function paperDate(lines: string[]): string | null {
  for (const l of lines) {
    if (letterheadLine(l)) continue;
    const d = DAY.exec(l);
    if (d) return iso(Number(d[3]), Number(d[2]), Number(d[1]));
  }
  return null;
}

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * Do the paper and its file name mean one person? A slip of the pen in either is forgiven; another
 * name or another birth year is not (a paper made from another patient's one, half changed).
 */
export function samePerson(a: Person, b: Person): boolean {
  if (a.birthYear && b.birthYear && a.birthYear !== b.birthYear) return false;
  const near = (x: string, y: string) => {
    const [p, q] = [nameKey(x), nameKey(y)];
    return distance(p, q) < Math.max(p.length, q.length) * 0.34;
  };
  return near(a.lastName, b.lastName) && near(a.firstName, b.firstName);
}

/** Man or woman, as the paper says or shows it: its own words, a study only one of them has, then the name's ending. */
export function sexOnPaper(lines: string[], path: string, person: Person): PaperSex {
  const said = /(?<!\p{L})(?:жинси|jinsi)\s*[:–—-]*\s*(\p{L}+)/iu.exec(lines.slice(0, 40).join("\n"))?.[1]?.toLowerCase();
  if (said && /^(?:а|аёл|ayol|a|ж|жен.*)$/u.test(said)) return "FEMALE";
  if (said && /^(?:э|эркак|erkak|e|м|муж.*)$/u.test(said)) return "MALE";
  const file = parts(path).at(-1) ?? "";
  if (/аёл|бачадон|хомила|ҳомила|ayol/iu.test(file)) return "FEMALE";
  if (/эркак|ёр[гғ]о[кқ]|erkak/iu.test(file)) return "MALE";
  const last = nameKey(person.lastName);
  const middle = nameKey(person.middleName);
  if (/(?:ovna|evna|ichna|qizi|kizi)$/.test(middle) || /(?:ova|eva|ina|aya)$/.test(last)) return "FEMALE";
  if (/(?:ovich|evich|ich|ogli|ugli)$/.test(middle) || /(?:ov|ev|in|iy|skiy)$/.test(last)) return "MALE";
  return "UNKNOWN";
}

export type PaperBlock =
  | { t: "text"; text: string }
  /** An organ or a part of the study, with what is written after it on the same line. */
  | { t: "part"; title: string; text: string }
  | { t: "table"; rows: string[][] }
  /** The conclusion or the diagnosis: what the reader looks for first. */
  | { t: "key"; title: string; lines: string[] }
  | { t: "advice"; title: string; lines: string[] };

export interface PaperView {
  /** "УТТ диагностика", printed small over the title. */
  over: string;
  title: string;
  /** A visit paper (diagnosis and treatment), not a study report. */
  visit: boolean;
  person: Person | null;
  writtenDate: string | null;
  blocks: PaperBlock[];
  doctor: string | null;
  phone: string | null;
  /** The paper says the phone also answers on Telegram / WhatsApp. */
  messengers: boolean;
}

const KEY = /^(хулоса|xulosa|заключение|ташхис|tashxis|диагноз|хамрох|ҳамроҳ|hamroh|асорати|asorati)\s*:\s*(.*)$/iu;
const ADVICE = /^(тавсия(?:лар)?|tavsiya(?:lar)?|рекомендации)\s*:\s*(.*)$/iu;
const PART =
  /^(жигар|ўт пуфаги|умумий ўт йўли(?: \(холедох\))?|ошкозон ости бези|ошқозон ости бези|тало[кқ]|[ўу]нг буйрак|чап буйрак|сийдик [кқ]опи|бачадон(?: б[ўу]йни| найлари)?|тухумдон|ўнг тухумдон|чап тухумдон|простата бези|сийдик чиқарув йўли|миокарднинг қисқарувчанлик фаолияти|митрал клапан|аортал клапан|[ўқк][ўу]?шимча маълумотлар|фетометрия|допплерометрия|ҳомила|йўлдош ва хомила атрофи суви)\s*:\s*(.*)$/iu;
const PART_ALONE = /^(?:бўйин қисми|[ўу]нг бўлак|чап бўлак|суммар хажми|ўнг тухум|чап тухум|ортиқлари|ўнг|чап|м-режимидаги ўлчамлар.*|(?:чап|ўнг) қоринча (?:параметрлари.*|ди[ао]столик функцияси)|бачадон\s?артерияси|киндик\s?артерияси|мия ўрта\s?артерияси)$/iu;

/**
 * Lays a stored paper out: letterhead and phone lines off (the clinic's own blank has them; `clinic`:
 * its names, which the old letterhead repeats), the rest in its order, nothing lost.
 */
export function viewPaper(text: string, clinic: (string | null | undefined)[] = []): PaperView {
  const own = new Set(clinic.map((c) => nameKey(c ?? "")).filter(Boolean));
  const lines = text.split("\n").map((l) => l.trimEnd());
  const at = patientLineAt(lines);
  const before = lines.slice(0, Math.max(at, 0)).map((l) => l.trim());
  // Whatever stands above the licence and the address is the old letterhead too (the clinic's name, a slogan).
  const head = before.slice(before.findLastIndex((l) => LICENCE_OR_ADDRESS.test(l)) + 1).filter((l) => /\p{L}/u.test(l) && !letterheadLine(l) && !own.has(nameKey(l)));
  // The title is the last line before the patient; under a heading in capitals that line is already text.
  const capitals = head.findIndex((l) => l.length > 5 && l === l.toUpperCase());
  const titleAt = capitals >= 0 ? capitals : head.length - 1;
  const title = (head[titleAt] ?? "").replace(/[.:\s]+$/, "");
  const over = head.slice(0, Math.max(titleAt, 0)).join(" · ");
  const person = personOnPaper(lines);
  const blocks: PaperBlock[] = [];
  let doctor: string | null = null;
  let phone: string | null = null;
  let messengers = false;
  let open: Extract<PaperBlock, { lines: string[] }> | null = null;

  const put = (raw: string) => {
    const l = raw.trim();
    if (!l) return;
    if (l.includes("\t")) {
      open = null;
      const last = blocks.at(-1);
      const cells = l.split("\t").map((c) => c.trim());
      if (last?.t === "table") last.rows.push(cells);
      else blocks.push({ t: "table", rows: [cells] });
      return;
    }
    const plain = l.replace(/^!! /, "");
    const advice = ADVICE.exec(plain);
    const key = advice ? null : KEY.exec(plain);
    if (advice || key) {
      const m = (advice ?? key)!;
      const block: Extract<PaperBlock, { lines: string[] }> = { t: advice ? "advice" : "key", title: m[1]!, lines: m[2]!.trim() ? [m[2]!.trim()] : [] };
      open = block;
      blocks.push(block);
      return;
    }
    if (open) {
      open.lines.push(l);
      return;
    }
    const part = PART.exec(l);
    if (part) blocks.push({ t: "part", title: part[1]!, text: part[2]!.trim() });
    else if (PART_ALONE.test(l.replace(/[:.\s]+$/, ""))) blocks.push({ t: "part", title: l.replace(/[:.\s]+$/, ""), text: "" });
    else blocks.push({ t: "text", text: l });
  };

  for (const l of head.slice(titleAt + 1)) put(l);
  if (at >= 0 && person) {
    // The patient and the date stand in the blank's own line; anything else said there (sex, address) stays.
    const line = lines[at]!.trim().replace(PATIENT, "");
    const y = YEAR.exec(line);
    const rest = (y ? line.slice(y.index + 4) : "")
      .replace(/^\s*[-–—]?\s*(?:й(?:ил)?|y(?:il)?)?(?!\p{L})[\s.,–—-]*/iu, "")
      .replace(new RegExp(`${DATE_WORD.source}\\s*[:.–—-]*\\s*[\\d.,/ ]*\\s*[-–—]?\\s*(?:й|y)?(?!\\p{L})\\.?`, "iu"), "")
      .trim();
    if (/[\p{L}\d]/u.test(rest)) put(rest);
  } else if (at >= 0) {
    // A name that could not be read is shown as written.
    put(lines[at]!);
  }
  for (const raw of lines.slice(at + 1)) {
    const l = raw.trim();
    if (doctor === null && DOCTOR.test(l)) {
      doctor = l.replace(DOCTOR, "").replace(/[\s_]+$/, "").trim();
      open = null;
      continue;
    }
    if (doctor !== null) {
      if (/^\+?[\d\s()-]{9,}$/.test(l)) {
        phone = l;
        continue;
      }
      if (/^\(.*(?:тел|telegram|телеграм|whatsapp|ватсап).*\)$/iu.test(l)) {
        messengers ||= /telegram|телеграм/iu.test(l);
        continue;
      }
    }
    if (at < 0 && letterheadLine(l)) continue;
    put(raw);
  }
  const study = /утт|эхокардиограф|узи|текширув|диагностика/iu.test(`${over} ${title}`) || blocks.some((b) => b.t === "key" && /^(?:хулоса|xulosa|заключение)$/iu.test(b.title));
  const dx = blocks.some((b) => b.t === "key" && /^(?:ташхис|tashxis|диагноз)$/iu.test(b.title));
  return { over, title, visit: !study && dx, person, writtenDate: paperDate(at < 0 ? lines : lines.slice(at)), blocks: blocks.filter((b) => !("lines" in b) || b.lines.length > 0), doctor, phone, messengers };
}

/** The line that says what a paper is about: the diagnosis, or the study's conclusion. */
export function paperGist(v: PaperView): string {
  const key = v.blocks.find((b) => b.t === "key");
  return key?.t === "key" ? key.lines.join(" ") : "";
}

/** What the doctor wrote, without the old letterhead, the patient line and the signature (for reading beside a visit). */
export function paperBody(text: string): string {
  const lines = text.replace(/^!! /gm, "").split("\n");
  const at = lines.findIndex((l) => /^\s*(?:бемор|bemor)/iu.test(l));
  const end = lines.findLastIndex((l) => /^\s*(?:врач|шифокор|vrach|shifokor)\s*:/iu.test(l));
  const body = lines.slice(at + 1, end > at ? end : undefined);
  if (at >= 0 && /^\s*(?:сана|sana)\s*:?[\s\d./-]*(?:й|y)?\.?\s*$/iu.test(body[0] ?? "")) body.shift();
  return body.join("\n").trim() || text.trim();
}
