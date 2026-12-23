import { CURRENCY_MINOR_DIGITS } from "@/lib/money";

/** Same day of the month, `n` months on; the last day when the month is shorter (31 Jan → 28 Feb). */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * A debt in `count` monthly parts of whole currency units; the remainder goes to the last one, so the parts
 * always add up to the debt exactly. Null when the debt is too small to split like that.
 */
export function splitDebt(totalMinor: bigint, count: number, firstDue: string, currency: string): { dueOn: string; amountMinor: bigint }[] | null {
  const unit = 10n ** BigInt(CURRENCY_MINOR_DIGITS[currency] ?? 2);
  const each = (totalMinor / BigInt(count) / unit) * unit;
  if (each <= 0n) return null;
  return Array.from({ length: count }, (_, i) => ({ dueOn: addMonths(firstDue, i), amountMinor: i < count - 1 ? each : totalMinor - each * BigInt(count - 1) }));
}
