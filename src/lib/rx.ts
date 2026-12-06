import { courseTotal, slotsOf, type Slot } from "./rx-schedule";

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
  if (p.drug.toLocaleLowerCase().includes(inn.toLocaleLowerCase())) return p.drug;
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

/**
 * How to take it, in one line patients read correctly: the dose, then WHEN by the
 * time of day rather than "twice daily" ("½ tabletka — ertalab 08:00, kechqurun 20:00
 * · ovqatdan keyin · 14 kun · jami 14 tabletka").
 */
export function rxHowText(p: { dose: string; frequency?: string | null; times?: string | null; route?: string | null; durationDays?: number | null; instructions?: string | null }, w: RxWords): string {
  const slots = slotsOf(p.times);
  const when = slots.length ? slots.map((s) => `${w.slot[s.slot].toLocaleLowerCase()} ${s.time}`).join(", ") : (p.frequency ?? "");
  const perDay = slots.length || null;
  const total = perDay ? courseTotal(p.dose, perDay, p.durationDays) : null;
  const head = [p.dose.trim(), when].filter(Boolean).join(" — ");
  return [head, p.route, p.instructions, p.durationDays ? (w.months && p.durationDays >= 30 && p.durationDays % 30 === 0 ? w.months(p.durationDays / 30) : w.days(p.durationDays)) : null, total ? w.total(total.amount, total.unit) : null]
    .map((x) => x?.trim())
    .filter(Boolean)
    .join(" · ");
}
