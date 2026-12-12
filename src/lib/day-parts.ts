export const DAY_PARTS = ["morning", "afternoon", "evening"] as const;
export type DayPart = (typeof DAY_PARTS)[number];

/**
 * Splits the free times of one day into morning (before 12:00), afternoon
 * (12:00–16:59) and evening (from 17:00) on the clinic's clock. Empty parts are left out.
 */
export function groupByDayPart(slots: string[], timeZone: string): { part: DayPart; slots: string[] }[] {
  const hour = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone });
  const of = (iso: string): DayPart => {
    const h = Number(hour.format(new Date(iso)));
    return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
  };
  return DAY_PARTS.map((part) => ({ part, slots: slots.filter((s) => of(s) === part) })).filter((g) => g.slots.length > 0);
}
