"use client";

import { Check, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { useMedicineBase } from "@/components/use-medicine-base";
import { findMedicines, medicineLabel, sameMedicine, type MedicineOption } from "@/lib/medicines";

/**
 * Around the name, strength (children) and form of a medicine being written: right under the name, what the base already holds under that
 * name, every strength of it, so that nothing is written a second time.
 */
export function KnownMedicines({ slug, self, children, form }: { slug: string; self?: MedicineOption; children: ReactNode; form: ReactNode }) {
  const t = useTranslations("medicines");
  const { items } = useMedicineBase(slug, { now: true });
  const [v, setV] = useState({ name: self?.name ?? "", strength: self?.strength ?? "", form: self?.form ?? "tablet" });
  const [touched, setTouched] = useState(false);
  const others = (items ?? []).filter((m) => m.id !== self?.id);
  const on = touched && items !== null && v.name.trim().length >= 2;
  const found = on ? findMedicines(others, v.name, 40).sort((a, b) => medicineLabel(a).localeCompare(medicineLabel(b), undefined, { numeric: true })) : [];
  const twin = on ? others.find((m) => sameMedicine(m, v)) : undefined;
  const shown = twin && !found.includes(twin) ? [twin, ...found] : found;
  return (
    <div
      className="space-y-4"
      onInput={(e) => {
        const el = e.target as HTMLInputElement;
        if (el.name !== "name" && el.name !== "strength" && el.name !== "form") return;
        setTouched(true);
        setV((x) => ({ ...x, [el.name]: el.value }));
      }}
    >
      {children}
      <div aria-live="polite">
        {twin ? (
          <p className="mb-2 flex items-start gap-2 rounded-[8px] bg-danger-soft px-3 py-2 text-[0.84375rem] font-semibold text-danger">
            <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" /> {t("exactInBase", { name: medicineLabel(twin) })}
          </p>
        ) : null}
        {shown.length ? (
          <section aria-label={t("inBase")} className="rounded-[8px] border border-border bg-surface-2 p-3">
            <p className="text-[0.8125rem] font-semibold">
              {t("inBase")} <span className="font-normal tabular-nums text-text-3">{shown.length}</span>
            </p>
            <ul tabIndex={0} aria-label={t("inBase")} className="mt-2 flex max-h-44 flex-wrap gap-1.5 overflow-y-auto">
              {shown.map((m) => (
                <li key={m.id} className="max-w-full">
                  <a
                    href={`/c/${slug}/medicines/${m.id}`}
                    target="_blank"
                    rel="noreferrer"
                    className={`inline-flex min-h-9 max-w-full items-center gap-1.5 rounded-[8px] border bg-surface px-2.5 py-1 text-[0.8125rem] hover:border-accent ${m === twin ? "border-danger" : "border-border-strong"}`}
                  >
                    <span className="min-w-0 break-words font-semibold">{medicineLabel(m)}</span>
                    <span className="shrink-0 text-text-3">{t(`form.${m.form}` as never)}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ) : on ? (
          <p className="flex items-center gap-1.5 text-[0.8125rem] text-text-2">
            <Check aria-hidden className="size-4 shrink-0 text-success" /> {t("notInBase")}
          </p>
        ) : null}
      </div>
      {form}
    </div>
  );
}
