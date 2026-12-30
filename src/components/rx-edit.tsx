"use client";

import { Pencil } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { TimesField } from "@/components/rx-times";
import { Form } from "@/components/ui/form";
import { buttonClass } from "@/components/ui/primitives";
import type { FormState } from "@/lib/form-state";
import { parseTimes } from "@/lib/rx-schedule";
import type { RxLine } from "@/lib/treatment-assist";

const input = "h-10 w-full rounded-[8px] border border-border-strong bg-surface-2 px-3 text-[0.9375rem] text-text focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]";

/**
 * Changes a medicine already on the sheet: the hours, the dose, the days, the
 * note. The record keeps both - the first line is cancelled and the corrected
 * one is written in its place (see changePrescription).
 */
export function RxEdit({ action, slug, encounterId, prescriptionId, line, label, allergic }: { action: (s: FormState, fd: FormData) => Promise<FormState>; slug: string; encounterId: string; prescriptionId: string; line: RxLine; label: string; allergic: boolean }) {
  const t = useTranslations("clinic.rx");
  const id = useId();
  const [times, setTimes] = useState(line.times);
  const [freq, setFreq] = useState(line.frequency);
  const changeTimes = (v: string) => {
    const before = parseTimes(times).length;
    const n = parseTimes(v).length;
    setTimes(v);
    // "kuniga 2 mahal" follows the number of hours.
    if (n && n !== before) setFreq(t("perDay", { count: n }));
  };
  return (
    <details className="group/ed basis-full">
      {/* The pencil stands in the row itself, beside the cross: the list stays short and the writing box near. */}
      <summary aria-label={t("editOf", { name: label })} title={t("edit")} className="absolute right-10 top-2 grid size-8 cursor-pointer list-none place-items-center rounded-[8px] text-accent hover:bg-accent-soft group-open/ed:bg-accent-soft [&::-webkit-details-marker]:hidden">
        <Pencil aria-hidden className="size-4" />
      </summary>
      <Form action={action} className="mt-2 space-y-3 rounded-[8px] border border-border bg-surface-2/60 p-3">
        <input type="hidden" name="$slug" value={slug} />
        <input type="hidden" name="encounterId" value={encounterId} />
        <input type="hidden" name="prescriptionId" value={prescriptionId} />
        {(["drug", "inn", "route", "medicineId"] as const).map((k) => (
          <input key={k} type="hidden" name={k} value={line[k]} />
        ))}
        <input type="hidden" name="times" value={times} />
        <div className="space-y-1.5">
          <p className="text-[0.8125rem] font-medium">{t("intakeTimes")}</p>
          <TimesField value={times} onChange={changeTimes} name={label} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1 text-[0.8125rem] font-medium" htmlFor={`${id}-d`}>
            {t("doseLabel")}
            <input id={`${id}-d`} name="dose" defaultValue={line.dose} required maxLength={100} className={input} />
          </label>
          <label className="space-y-1 text-[0.8125rem] font-medium" htmlFor={`${id}-n`}>
            {t("daysLabel")}
            <input id={`${id}-n`} name="durationDays" type="number" min={1} max={3650} defaultValue={line.durationDays} className={input} />
          </label>
        </div>
        <label className="block space-y-1 text-[0.8125rem] font-medium" htmlFor={`${id}-f`}>
          {t("frequency")}
          <input id={`${id}-f`} name="frequency" value={freq} onChange={(e) => setFreq(e.target.value)} required maxLength={120} className={input} />
        </label>
        <label className="block space-y-1 text-[0.8125rem] font-medium" htmlFor={`${id}-i`}>
          {t("instructions")}
          <input id={`${id}-i`} name="instructions" defaultValue={line.instructions} maxLength={1000} className={input} />
        </label>
        {allergic ? (
          <label className="flex items-start gap-2 text-[0.8125rem] text-danger">
            <input type="checkbox" name="allergyOverride" className="mt-0.5 size-4 accent-[var(--accent)]" />
            <span>{t("allergyConfirm")}</span>
          </label>
        ) : null}
        <button className={buttonClass("primary", "sm")}>{t("editSave")}</button>
      </Form>
    </details>
  );
}
