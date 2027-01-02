/**
 * Medicines written the way doctors write them on paper — one line each — and
 * split into the prescription's fields:
 *
 *   "Таб. Брелор 90 1 таб 2 махал 8:30-20:30да 3 ой"
 *      → drug "Брелор 90", dose "1 таб", 2 a day, 08:30 and 20:30, 90 days
 *   "Тивортин 100,0 венага 5 кун"            → drug "Тивортин", dose "100,0", into a vein, 5 days
 *   "Фленокс(эноксапарин) 0.6 тери остига 5 кун" → INN "эноксапарин", under the skin
 *   "Натрий хлор 0,9%-200,0+Изокет 0,1%-5,0 венага секин қон босими назоратида. 3 кун"
 *      → a drip (the whole mixture is the medicine), note "секин қон босими назоратида"
 *
 * Uzbek (Latin and Cyrillic), Russian and English words are understood. A line
 * that names no dose, route, times or days (e.g. "Тўғри овқатланиш…") is a
 * recommendation, not a medicine. Nothing is guessed silently: the doctor sees
 * every split line before it is added.
 */

export type RxRoute = "oral" | "iv" | "ivDrip" | "im" | "sc" | "sublingual" | "inhaled" | "topical";

export interface QuickRx {
  drug: string;
  inn: string;
  /** "" when the line gives none (a drip mixture): the form puts its own word there. */
  dose: string;
  /** Written as a tablet ("Таб. …"): the form puts "1 tablet" when no dose is given. */
  tablet: boolean;
  route: RxRoute | null;
  /** How many times a day (from "2 махал" or from the clock times). */
  perDay: number | null;
  /** Not taken every day, or counted in hours, as written ("ҳар 2 кунда 1 маҳал", "ҳафтада 2 марта", "ҳар 8 соатда"); "" = daily. */
  every: string;
  /** "08:30, 20:30" */
  times: string;
  durationDays: number | null;
  /** Taken without an end date ("доимий", "постоянно"). */
  longTerm: boolean;
  /** The rest of the line ("секин, қон босими назоратида"). */
  note: string;
}

export type QuickLine = { kind: "rx"; source: string; rx: QuickRx } | { kind: "advice"; source: string; text: string };

const L = "a-zа-яёўқғҳʻʼ'’`";
const W = `[${L}]`;

const word = (alts: string) => new RegExp(`(?<!${W})(?:${alts})(?!${W})`, "i");
const ROUTES: [RxRoute, RegExp][] = [
  ["ivDrip", word(`(?:(?:венага|venaga|в/в|вв|iv)\\s*)?(?:томчилаб|tomchilab|капельно|kapelno|drip)`)],
  ["iv", word(`венага|venaga|венаичига|vena\\s*ichiga|в/в|внутривенно|vnutrivenno|iv`)],
  ["im", word(`мушак\\s*ичига|mushak\\s*ichiga|в/м|внутримышечно|im`)],
  ["sc", word(`тери\\s*остига|teri\\s*ostiga|т/о|п/к|подкожно|sc`)],
  ["sublingual", word(`тил\\s*остига|til\\s*ostiga|под\\s*язык|сублингвально|under\\s*the\\s*tongue`)],
  ["inhaled", word(`ингаляци\\S*|ingalyatsi\\S*|inhal\\S*`)],
  ["topical", word(`сиртдан|sirtdan|суртиш|surtish|наружно|on\\s*the\\s*skin`)],
  ["oral", word(`ичишга|ichishga|оғиз\\s*орқали|og[ʻ'’]?iz\\s*orqali|перорально|внутрь|by\\s*mouth`)],
];

const COUNT = `(?:\\d+(?:\\s*-\\s*\\d+)?|бир|bir|икки|ikki|уч|uch)\\s*-?\\s*(?:махал|маҳал|mahal|марта|marta|кун|kun)(?!${W})`;
/** A rhythm that is not "so many times a day". It must never be read as a daily one. */
const INTERVAL = new RegExp(
  `(?<![${L}\\d])(?:${[
    // ҳар 2 кунда (1 маҳал) · 3 кунда 1 марта · ҳар 8 соатда
    `(?:ҳар|хар|har)\\s+\\d+\\s*-?\\s*(?:кунда|kunda|соатда|soatda|ҳафтада|хафтада|haftada)(?:\\s+${COUNT})?`,
    `\\d+\\s*-?\\s*(?:кунда|kunda|ҳафтада|хафтада|haftada)\\s+${COUNT}`,
    // ҳафтада 2 марта · ҳафтасига 3 кун · 2 марта ҳафтада · ҳар ҳафта · ойда 1 марта
    `(?:(?:ҳар|хар|har)\\s+)?(?:ҳафта|хафта|hafta|ой|oy)(?:да|сига|da|siga)\\s+${COUNT}`,
    `${COUNT}\\s+(?:ҳафта|хафта|hafta|ой|oy)(?:да|сига|da|siga)`,
    `(?:ҳар|хар|har)\\s+(?:ҳафта|хафта|hafta|ой|oy)(?:да|da)?`,
    `(?:кун|kun)\\s*-?\\s*(?:ора|ora)(?:лаб|lab)?(?:\\s+${COUNT})?`,
    `(?:\\d+\\s*раз\\S*\\s+|раз\\s+)в\\s+(?:\\d+\\s*(?:дн\\S*|нед\\S*)|неделю|месяц)`,
    `(?:\\d+\\s*раз\\S*\\s+)?(?:через\\s+день|кажд\\S*\\s+\\d+\\s*(?:дн\\S*|час\\S*|нед\\S*)|еженедельно)`,
    `every\\s+(?:other\\s+day|\\d+\\s*(?:days?|hours?|weeks?)|week|month)`,
    `(?:\\d+\\s*times?|once|twice)\\s+(?:(?:a|per|every)\\s+(?:week|month|\\d+\\s*days)|weekly)`,
  ].join("|")})(?!${W})`,
  "i",
);

/** Whether a stored "how often" is a rhythm of days, weeks or hours and not a count for every day. */
export const isInterval = (frequency: string | null | undefined): boolean => INTERVAL.test(frequency ?? "");

/** Words that begin a note ("қон босими назоратида", "ovqatdan keyin", "ЭКГ динамикасига қараб"). */
const NOTE_START = new RegExp(
  `(?<!${W})(?:қон\\s*босими|qon\\s*bosimi|пулс|puls|pulse|экг|ekg|ecg|овқат|ovqat|секин|sekin|наҳорга|nahorga|ухлашдан|uxlashdan|сув\\s*билан|suv\\s*bilan|под\\s*контрол|медленно|после\\s*еды|до\\s*еды|во\\s*время\\s*еды|натощак|blood\\s*pressure|slowly|after\\s*meals?|before\\s*meals?|with\\s*food)`,
  "i",
);

const TABLET_PREFIX = new RegExp(`^(?:таб|tab|табл|tabl|капс|kaps|caps|др|dr)\\.?\\s+`, "i");
const FORM_PREFIX = new RegExp(`^(?:амп|amp|фл|fl|р-р|sol|сироп|sirop|шам|sham|суспензия)\\.?\\s+`, "i");

const UNIT = `(?:таб\\S*|tab\\S*|капс\\S*|kaps\\S*|caps\\S*|драже|ампула|амп\\.?|amp\\.?|флакон|flakon|мл|ml|томчи|tomchi|кап\\.?|капли|доза|doza|пакет|paket|саше|ед\\.?|ЕД|XB|ХБ|МЕ|IU|шприц|shprits|ингаляция|пуф|puf|мг|mg|г|g)`;
const NUMBER = `(?:\\d+(?:[.,]\\d+)?(?:\\s*\\/\\s*\\d+)?|½|¼|¾)`;

/** "8:30-20:30", "8.00, 14.00 ва 20.00", "19:00да" → ["08:30", "20:30"] */
const TIME = /(?<![\d.,])([01]?\d|2[0-3])[:.]([0-5]\d)(?![\d%])/g;

/** Parts of the day written as words, and the hour each stands for. */
const DAY_PARTS: [RegExp, string][] = [
  [new RegExp(`(?<!${W})(?:эрталаб|ertalab|утром|morning|in\\s+the\\s+morning)(?:\\s*(?:да|da))?(?!${W})`, "gi"), "08:00"],
  [new RegExp(`(?<!${W})(?:тушда|tushda|тушликда|tushlikda|кундузи|kunduzi|днём|днем|в\\s*обед|at\\s+noon|midday)(?!${W})`, "gi"), "13:00"],
  [new RegExp(`(?<!${W})(?:кечқурун|кечкурун|kechqurun|вечером|evening|in\\s+the\\s+evening)(?!${W})`, "gi"), "20:00"],
  [new RegExp(`(?<!${W})(?:кечаси|kechasi|на\\s*ночь|ночью|at\\s+night)(?!${W})`, "gi"), "22:00"],
];

function pad(h: string, m: string) {
  return `${h.padStart(2, "0")}:${m}`;
}

function cut(s: string, re: RegExp): { rest: string; m: RegExpMatchArray | null } {
  const m = s.match(re);
  if (!m || m.index === undefined) return { rest: s, m: null };
  return { rest: `${s.slice(0, m.index)} \u0000 ${s.slice(m.index + m[0].length)}`, m };
}

const tidy = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:)])/g, "$1")
    .replace(/^[\s,.;:–—-]+|[\s,;:–—-]+$/g, "")
    .trim();

export function parseQuickLine(raw: string): QuickLine | null {
  const source = raw.trim();
  // "1.", "6)", "- ", "• " numbering off.
  let s = source.replace(/^(?:\d{1,2}\s*[.)](?!\d)\s*|[-•*·]\s+)/, "").trim();
  if (!s) return null;

  const plain = s;
  let every = "";
  let r = cut(s, INTERVAL);
  if (r.m) {
    every = r.m[0].replace(/\s+/g, " ").trim();
    s = r.rest;
  }

  let longTerm = false;
  r = cut(s, /(?:доимий|doimiy|доимо|doimo|постоянно|длительно|uzoq\s*muddat|узоқ\s*муддат|long[-\s]?term)\S*/i);
  if (r.m) {
    longTerm = true;
    s = r.rest;
  }

  // Course length.
  let durationDays: number | null = null;
  r = cut(s, new RegExp(`(\\d+(?:[.,]5)?)\\s*-?\\s*(кун|kun|дн\\S*|день|сут\\S*|day\\S*|ҳафта|hafta|нед\\S*|week\\S*|ой|oy|мес\\S*|month\\S*)(?!${W})`, "i"));
  if (r.m) {
    const n = Number(r.m[1]!.replace(",", "."));
    const u = r.m[2]!.toLowerCase();
    const mult = /^(ой|oy|мес|month)/.test(u) ? 30 : /^(ҳафта|hafta|нед|week)/.test(u) ? 7 : 1;
    durationDays = Math.round(n * mult);
    s = r.rest;
  }

  // Clock times (with a trailing "да"/"da"/"ga").
  const times: string[] = [];
  s = s.replace(new RegExp(`${TIME.source}(?:\\s*(?:да|da|га|ga|в|ч))?(?!${W})`, "gi"), (_m, h: string, m: string) => {
    times.push(pad(h, m));
    return " \u0000 ";
  });
  // The part of the day as a word ("1 таб эрталаб", "ertalab va kechqurun", "утром и вечером"):
  // the clinic's usual hours, so the line reads as the doctor wrote it and the schedule is right.
  for (const [re, at] of DAY_PARTS) {
    s = s.replace(re, () => {
      if (!times.includes(at)) times.push(at);
      return " \u0000 ";
    });
  }
  times.sort();
  // "8:30 - 20:30", "8:00 ва 20:00": the connectors between times go too.
  s = s.replace(/\u0000(?:\s*(?:[-–—,/]|ва|va|и|and)\s*\u0000)+/gi, "\u0000");

  // Times a day.
  let perDay: number | null = null;
  r = cut(s, new RegExp(`(?:кунига|kuniga|суткада|в\\s*день)?\\s*(\\d)\\s*-?\\s*(?:махал|mahal|маҳал|марта|marta|раз\\S*|times?)(?:\\s*(?:кунига|kuniga|в\\s*день|a\\s*day|daily))?(?!${W})`, "i"));
  if (r.m) {
    perDay = Number(r.m[1]);
    s = r.rest;
  }

  let route: RxRoute | null = null;
  for (const [k, re] of ROUTES) {
    r = cut(s, re);
    if (r.m) {
      route = k;
      s = r.rest;
      break;
    }
  }

  // The medicine part is what comes before the first recognised piece (or the first word of a note); the rest is the note.
  const marks = [s.indexOf("\u0000"), s.search(NOTE_START)].filter((x) => x >= 0);
  const firstMark = marks.length ? Math.min(...marks) : -1;
  let head = (firstMark >= 0 ? s.slice(0, firstMark) : s).trim();
  const tail = firstMark >= 0 ? s.slice(firstMark).replace(/\u0000/g, " ") : "";

  const tablet = TABLET_PREFIX.test(head);
  head = head.replace(TABLET_PREFIX, "").replace(FORM_PREFIX, "").trim();

  // INN in brackets: "Фленокс(эноксапарин)".
  let inn = "";
  head = head.replace(new RegExp(`\\s*\\((${W}[${L}\\s-]{2,})\\)`, "i"), (_m, x: string) => {
    inn = x.trim();
    return " ";
  });
  head = head.replace(/\s+/g, " ").trim();

  // Dose: "1 таб", "1/2 таб", "2 капс", "10 мл" at the end of the medicine part …
  let dose = "";
  const doseRe = new RegExp(`\\s(${NUMBER}\\s*${UNIT})\\.?$`, "i");
  const m1 = head.match(doseRe);
  const isMixture = /\+/.test(head) || /%\s*-\s*\d/.test(head);
  if (m1 && m1.index !== undefined && m1.index > 0 && !isMixture) {
    const before = head.slice(0, m1.index).trim();
    // "Карвиделол 6,25мг 1 таб": the strength stays with the name; "Аторис 40мг" alone is a name with a strength.
    if (/\d/.test(m1[1]!) && !/^(?:мг|mg|г|g)$/i.test(m1[1]!.replace(new RegExp(NUMBER), "").trim())) {
      dose = m1[1]!.trim();
      head = before;
    }
  }
  if (!dose && !isMixture) {
    // … or a bare amount after the name: "Тивортин 100,0", "Тиотриазолин 4,0", "Фленокс 0.6".
    const m2 = head.match(new RegExp(`\\s(\\d+[.,]\\d+|\\d+\\s*(?:мл|ml))$`, "i"));
    if (m2 && m2.index !== undefined && m2.index > 0 && !tablet) {
      dose = m2[1]!.trim();
      head = head.slice(0, m2.index).trim();
    }
  }

  // "… ҳар 2 кунда 1/2 таб": the amount written after the rhythm.
  let after = tail;
  if (!dose && every) {
    const d = cut(tail, new RegExp(`(?<![\\d.,/])${NUMBER}\\s*(?:таб|tab|капс|kaps|caps)[${L}]*\\.?(?!${W})`, "i"));
    if (d.m) {
      dose = d.m[0].trim();
      after = d.rest.replace(/\u0000/g, " ");
    }
  }

  const note = tidy(after.replace(/^[\s.]*да\b/i, ""));
  if (times.length && !perDay) perDay = times.length;

  const isRx = Boolean(dose || route || times.length || perDay || durationDays || tablet || longTerm || every);
  if (!isRx || !head || head.length < 2) return { kind: "advice", source, text: every ? tidy(plain) : tidy(s.replace(/\u0000/g, " ")) || source };

  return {
    kind: "rx",
    source,
    rx: { drug: tidy(head), inn, dose, tablet, route, perDay, every, times: times.join(", "), durationDays, longTerm, note },
  };
}

/**
 * The medicine's name (and strength) while only that much of the line is written: "Таб. амлес" → "амлес".
 * Null once the dose, hours, days or a way of taking follow, or when the line is a sentence.
 */
export function quickNameTyped(line: string): string | null {
  const s = line.trim().replace(/^(?:\d{1,2}\s*[.)](?!\d)\s*|[-•*·]\s+)/, "").replace(TABLET_PREFIX, "").replace(FORM_PREFIX, "").trim();
  if (s.length < 2 || s.split(/\s+/).length > 4 || !/\p{L}{2}/u.test(s)) return null;
  const q = parseQuickLine(line);
  if (q?.kind !== "rx") return s;
  const r = q.rx;
  // A bare number may still be the strength ("Конкор 2,5").
  return r.route || r.times || r.perDay || r.every || r.durationDays || r.longTerm || /\p{L}/u.test(r.dose) ? null : s;
}

export function parseQuickLines(text: string): QuickLine[] {
  return text
    .split(/\r?\n/)
    .map(parseQuickLine)
    .filter((x): x is QuickLine => x !== null);
}
