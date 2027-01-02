import { isInterval } from "./rx-quick";
import { parseTimes } from "./rx-schedule";
import type { RxLine } from "./treatment-assist";

/** "2 маҳал", "кунига 2 марта", "2 раза в день": a plain count for every day. */
const DAILY = /^(?:кунига|kuniga|суткада|в\s*день)?\s*(\d)\s*-?\s*(?:махал|mahal|маҳал|марта|marta|раз\S*|times?)(?:\s*(?:кунига|kuniga|в\s*день|a\s*day|daily))?$/i;

/**
 * The doctor's own earlier medicine brought back into the writing field: as one line of their shorthand
 * ("Таб. Брелор 90 1 таб 2 маҳал 8:30-20:30 3 ой"), corrected there, then read again. What the doctor
 * did not touch stays exactly as it was first written, whatever the reading of the line loses.
 */
export function rxOwnLine(l: RxLine): string {
  const cyr = /[а-яёўқғҳ]/i.test(l.drug);
  const times = parseTimes(l.times);
  // Anything but a plain daily count is written out as it is: "ҳар 2 кунда 1 маҳал" is not "2 маҳал".
  const perDay = isInterval(l.frequency) ? 0 : times.length || Number(DAILY.exec(l.frequency.trim())?.[1] ?? 0);
  const days = Number(l.durationDays) || 0;
  const tablet = /(^|[\s\d½¼¾/])(?:tab|таб)/iu.test(l.dose);
  const course = !days ? "" : days >= 30 && days % 30 === 0 ? `${days / 30} ${cyr ? "ой" : "oy"}` : `${days} ${cyr ? "кун" : "kun"}`;
  return [
    tablet ? (cyr ? "Таб." : "Tab.") : "",
    l.drug,
    l.dose,
    perDay ? `${perDay} ${cyr ? "маҳал" : "mahal"}` : l.frequency,
    times.map((x) => x.replace(/^0(\d)/, "$1")).join("-"),
    l.route,
    course,
    l.instructions,
  ]
    .map((x) => x.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ");
}

/** A line put into the field: its text, how that text reads back, and the medicine it came from. */
export interface PickedLine {
  text: string;
  read: RxLine | null;
  line: RxLine;
}

const letters = (drug: string) => drug.toLocaleLowerCase().replace(/[^\p{L}]+/gu, "");
const squeeze = (x: string) => x.replace(/\s+/g, " ").trim();

/** The picked line that a written line is: untouched, or the same medicine corrected. */
export function pickedFor(source: string, now: RxLine | null, picked: PickedLine[]): PickedLine | undefined {
  return (
    picked.find((p) => p.text === squeeze(source)) ??
    (now ? (picked.findLast((p) => p.read?.drug === now.drug) ?? picked.findLast((p) => p.read && letters(p.read.drug) === letters(now.drug))) : undefined)
  );
}

/** The corrected line: only what the doctor changed is taken from the text. */
export function mergePicked(source: string, now: RxLine | null, p: PickedLine, perDay: (n: number) => string): RxLine {
  if (p.text === squeeze(source) || !now || !p.read) return p.line;
  const out = { ...p.line };
  for (const k of ["drug", "dose", "frequency", "route", "durationDays", "times", "instructions"] as const) if (now[k] !== p.read[k]) out[k] = now[k];
  if (now.inn) out.inn = now.inn;
  // Another strength is another entry of the base.
  if (out.drug !== p.line.drug) out.medicineId = "";
  // The hours of a rhythm are written in it.
  if (isInterval(out.frequency) && out.frequency !== p.line.frequency) out.times = now.times;
  // "2 mahal" left in the text beside one hour or three: the hours are what the patient follows.
  const n = parseTimes(out.times).length;
  if (n && out.times !== p.line.times) out.frequency = perDay(n);
  return out;
}
