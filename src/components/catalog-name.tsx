"use client";

import { useLocale } from "next-intl";
import { inScript } from "@/lib/uz-script";

/**
 * A clinic catalog name (service, lab test, template) in the alphabet of the
 * chosen Uzbek interface: "Kardiolog koʻruvi" reads "Кардиолог кўруви" on the
 * Cyrillic screen. Only letters change, never words; the stored name is kept.
 */
export function CatalogName({ name }: { name: string }) {
  return <>{inScript(useLocale(), name)}</>;
}
