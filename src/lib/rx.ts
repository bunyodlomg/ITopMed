import { isInterval } from "./rx-quick";
import { courseTotal, slotsOf, type Slot } from "./rx-schedule";
import { toUzLatin } from "./uz-script";

/**
 * How a prescribed medicine is shown everywhere (screen, printed prescription,
 * visit summary, export): trade name with the international non-proprietary
 * name in brackets — "Trombonet 75 mg (klopidogrel)" — so the pharmacy can
 * dispense an equivalent when that brand is out of stock. The INN is left out
 * when the doctor already wrote it into the name.
 */
export function rxDrugLabel(p: { drug: string; inn?: string | null }): string {
  const inn = p.inn?.trim();
  if (!inn) return p.drug;
  // Written into the name already, in either script ("Konkor (бисопролол)" with the INN "bisoprolol").
  const plain = (x: string) => toUzLatin(x).toLocaleLowerCase();
  if (p.drug.toLocaleLowerCase().includes(inn.toLocaleLowerCase()) || plain(p.drug).includes(plain(inn))) return p.drug;
  return `${p.drug} (${inn})`;
}

/** Words for the prescription sentence, in the paper's language. */
export interface RxWords {
  slot: Record<Slot, string>;
  perDay: (count: number) => string;
  days: (count: number) => string;
  /** "3 oy" for a course of whole months (90 days); days are used when missing. */
  months?: (count: number) => string;
  total: (amount: string, unit: string) => string;
}

/** Words for the doctor's short line on a visit paper ("Таб. Брелор 90 мг 1 таб 2 маҳал 8:30-20:30да 3 ой."). */
export interface RxPaperWords {
  /** "Таб." before a tablet medicine. */
  tabPrefix: string;
  /** "таб": the short tablet word in the dose. */
  tabShort: string;
  perDay: (count: number) => string;
  /** "8:30-20:30да". */
  at: (times: string) => string;
  days: (count: number) => string;
  months?: (count: number) => string;
}


/**
 * The medicine as the doctor writes it on his own papers: short, one line, times
 * joined ("Таб. Брелор 90 мг 1 таб 2 маҳал 8:30-20:30да 3 ой."). No course total:
 * that is on the prescription.
 */
export function rxPaperLine(p: { drug: string; inn?: string | null; dose: string; frequency?: string | null; times?: string | null; route?: string | null; durationDays?: number | null; instructions?: string | null }, w: RxPaperWords): string {
  const slots = slotsOf(p.times);
  // Unicode letters:  does not see Cyrillic, so a tablet dose is found by its own words.
  const tablet = /(^|[\s\d½¼¾/])(?:tabletka|tablet|tab|таблетка|таблетки|табл|таб)/iu.test(p.dose);
  const dose = p.dose.replace(/(tabletka(?:lar)?|tablets?|таблетка(?:лар)?|таблетки|табл)\.?/giu, w.tabShort).trim();
  const times = slots.map((s) => s.time.replace(/^0(\d)/, "$1")).join("-");
  const course = p.durationDays ? (w.months && p.durationDays >= 30 && p.durationDays % 30 === 0 ? w.months(p.durationDays / 30) : w.days(p.durationDays)) : null;
  const line = [tablet ? w.tabPrefix : null, rxDrugLabel(p), dose, slots.length && !isInterval(p.frequency) ? w.perDay(slots.length) : p.frequency, times ? w.at(times) : null, p.route, p.instructions, course]
    .map((x) => x?.trim())
    .filter(Boolean)
    .join(" ");
  return /[.!?]$/.test(line) ? line : `${line}.`;
}

/**
 * How to take it, in one line patients read correctly: the dose, then WHEN by the
 * time of day rather than "twice daily" ("½ tabletka — ertalab 08:00, kechqurun 20:00
 * · ovqatdan keyin · 14 kun · jami 14 tabletka").
 */
export function rxHowText(p: { dose: string; frequency?: string | null; times?: string | null; route?: string | null; durationDays?: number | null; instructions?: string | null }, w: RxWords): string {
  const slots = slotsOf(p.times);
  // "Twice a week" is never told as hours alone: the patient would take it every day.
  const rhythm = isInterval(p.frequency);
  const when = slots.length ? [...(rhythm ? [p.frequency] : []), ...slots.map((s) => `${w.slot[s.slot].toLocaleLowerCase()} ${s.time}`)].join(", ") : (p.frequency ?? "");
  const perDay = rhythm ? null : slots.length || null;
  const total = perDay ? courseTotal(p.dose, perDay, p.durationDays) : null;
  const head = [p.dose.trim(), when].filter(Boolean).join(" — ");
  return [head, p.route, p.instructions, p.durationDays ? (w.months && p.durationDays >= 30 && p.durationDays % 30 === 0 ? w.months(p.durationDays / 30) : w.days(p.durationDays)) : null, total ? w.total(total.amount, total.unit) : null]
    .map((x) => x?.trim())
    .filter(Boolean)
    .join(" · ");
}
