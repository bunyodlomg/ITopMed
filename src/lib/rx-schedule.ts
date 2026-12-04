import { parseTabletFraction } from "./tablet-fraction";

/**
 * When a medicine is taken, in the four times of the day patients understand
 * best ("Universal Medication Schedule": morning, noon, evening, bedtime).
 * "1 tablet in the morning and 1 at bedtime" is read correctly far more often
 * than "twice daily", so the form offers these four and the paper prints them
 * as a small table. The stored value stays the clock times ("08:00, 22:00").
 */
export const SLOTS = ["morning", "noon", "evening", "bedtime"] as const;
export type Slot = (typeof SLOTS)[number];

/** The clock time each slot writes into the prescription. */
export const SLOT_TIME: Record<Slot, string> = { morning: "08:00", noon: "14:00", evening: "20:00", bedtime: "22:00" };

/** "08:30" → morning; "13:00" → noon; "19:00" → evening; "22:00" / "02:00" → bedtime. */
export function slotOf(time: string): Slot | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return null;
  const h = Number(m[1]);
  if (h > 23) return null;
  if (h >= 4 && h < 11) return "morning";
  if (h >= 11 && h < 17) return "noon";
  if (h >= 17 && h < 21) return "evening";
  return "bedtime";
}

export function parseTimes(times: string | null | undefined): string[] {
  return (times ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => /^\d{1,2}:\d{2}$/.test(x));
}

/** The slots (in day order) of a list of intake times, each with its own clock time. */
export function slotsOf(times: string | null | undefined): { slot: Slot; time: string }[] {
  const out: { slot: Slot; time: string }[] = [];
  for (const time of parseTimes(times)) {
    const slot = slotOf(time);
    if (slot && !out.some((x) => x.slot === slot)) out.push({ slot, time });
  }
  return out.sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
}

/** Times for the chosen slots, in day order: ["morning", "bedtime"] → "08:00, 22:00". */
export function timesFor(slots: Slot[]): string {
  return SLOTS.filter((s) => slots.includes(s))
    .map((s) => SLOT_TIME[s])
    .join(", ");
}

/** How much one dose is ("1/2 tabletka" → 0.5, "1 1/2" → 1.5, "2 tabletka" → 2, "5 ml" → 5), with its unit word. */
export function doseAmount(dose: string): { amount: number; unit: string } | null {
  const s = dose.trim();
  const f = parseTabletFraction(s);
  if (f) return { amount: f.whole + f.num / f.den, unit: s.replace(/^[\d\s/½¼¾⅛⅜⅝⅞.,]+/, "").trim() };
  const m = /^(\d+(?:[.,]\d+)?)\s*(.*)$/.exec(s);
  if (!m) return null;
  const amount = Number(m[1]!.replace(",", "."));
  return amount > 0 ? { amount, unit: m[2]!.trim() } : null;
}

/** 10.5 → "10½", 7.25 → "7¼", 3 → "3", 2.4 → "2,4". */
export function amountText(n: number): string {
  const whole = Math.floor(n + 1e-9);
  const rest = Math.round((n - whole) * 8) / 8;
  const frac: Record<number, string> = { 0.125: "⅛", 0.25: "¼", 0.375: "⅜", 0.5: "½", 0.625: "⅝", 0.75: "¾", 0.875: "⅞" };
  if (rest === 0) return String(whole);
  if (frac[rest] && Math.abs(n - whole - rest) < 1e-6) return `${whole || ""}${frac[rest]}`;
  return String(Number(n.toFixed(2))).replace(".", ",");
}

/**
 * How much the patient needs for the whole course: dose × times a day × days
 * ("1/2 tabletka", 2, 14 → 14 tabletka). Null when any part is unknown.
 */
export function courseTotal(dose: string, perDay: number, days: number | null | undefined): { amount: string; unit: string } | null {
  const d = doseAmount(dose);
  if (!d || !perDay || !days || days <= 0) return null;
  return { amount: amountText(d.amount * perDay * days), unit: d.unit };
}

/** "HH:MM" (zero-padded) for sorting and comparing intake times. */
const hm = (x: string) => x.padStart(5, "0");

/** The first intake time after `nowHm` across the medicines: today's, else tomorrow's first (null without any times). */
export function nextDose<T extends { times: string | null }>(meds: T[], nowHm: string): { time: string; med: T; tomorrow: boolean } | null {
  let best: { time: string; med: T } | null = null;
  let first: { time: string; med: T } | null = null;
  for (const m of meds)
    for (const time of parseTimes(m.times)) {
      if (hm(time) > hm(nowHm) && (!best || hm(time) < hm(best.time))) best = { time: hm(time), med: m };
      if (!first || hm(time) < hm(first.time)) first = { time: hm(time), med: m };
    }
  if (best) return { ...best, tomorrow: false };
  return first ? { ...first, tomorrow: true } : null;
}

/** One day's intake plan: each clock time with the medicines taken then, in time order. */
export function daySchedule<T extends { times: string | null }>(meds: T[]): { time: string; meds: T[] }[] {
  const by = new Map<string, T[]>();
  for (const m of meds) for (const time of parseTimes(m.times)) by.set(hm(time), [...(by.get(hm(time)) ?? []), m]);
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([time, list]) => ({ time, meds: list }));
}

/** The current local time as "HH:MM" in a time zone. */
export function nowHmIn(timeZone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(now);
}
