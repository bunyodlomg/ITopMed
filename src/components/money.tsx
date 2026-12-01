import { getLocale } from "next-intl/server";
import { formatMoneyText } from "@/lib/money";

/**
 * Localized currency formatting; whole sums without trailing ",00". The same text the
 * browser shows (formatMoneyText), so a sum reads alike on every screen of one language
 * ("230 000 сум", not "230 000 UZS" on one page and "сум" on the next).
 */
export async function moneyFormatter() {
  const locale = await getLocale();
  return (minor: bigint, currency: string) => formatMoneyText(minor, currency, locale);
}
