/**
 * A calendar date in words, the same in the browser as on the server.
 * Browsers ship without Uzbek date data ("M12 15, Tue"), so Uzbek month and
 * weekday names are spelled here; Russian and English use Intl as usual.
 */
const UZ = {
  "uz-Latn": {
    months: ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"],
    days: ["yakshanba", "dushanba", "seshanba", "chorshanba", "payshanba", "juma", "shanba"],
  },
  "uz-Cyrl": {
    months: ["январ", "феврал", "март", "апрел", "май", "июн", "июл", "август", "сентабр", "октабр", "ноябр", "декабр"],
    days: ["якшанба", "душанба", "сешанба", "чоршанба", "пайшанба", "жума", "шанба"],
  },
} as const;

/** "2026-12-15" → "15-dekabr, seshanba" / "вторник, 15 декабря" / "Tuesday, December 15". */
export function dateInWords(isoDate: string, locale: string): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(+d)) return isoDate;
  const uz = UZ[locale as keyof typeof UZ];
  if (uz) return `${d.getUTCDate()}-${uz.months[d.getUTCMonth()]}, ${uz.days[d.getUTCDay()]}`;
  return new Intl.DateTimeFormat(locale, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(d);
}
