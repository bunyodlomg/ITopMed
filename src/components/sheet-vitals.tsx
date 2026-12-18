"use client";

import { Activity, Check, Pencil, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { FormState } from "@/lib/form-state";
import { TONE_CLASS, TONE_MARK, vitalRows, type VitalRow } from "@/lib/vital-norms";

const FIELDS = [
  { kind: "SYSTOLIC_BP", short: "sys", width: "w-16" },
  { kind: "DIASTOLIC_BP", short: "dia", width: "w-16" },
  { kind: "HEART_RATE", short: "pulse", width: "w-16" },
  { kind: "SPO2", short: "spo2", width: "w-16" },
  { kind: "TEMPERATURE", short: "temp", width: "w-16" },
  { kind: "WEIGHT", short: "weight", width: "w-16" },
  { kind: "HEIGHT", short: "height", width: "w-16" },
  { kind: "WAIST", short: "waist", width: "w-16" },
] as const;

/**
 * Today's measurements on the visit sheet: coloured chips (blue below, green normal, yellow
 * borderline, red above), and for the doctor of an open visit a small form to add or correct
 * them - pressure, pulse and its rhythm, SpO2, temperature, weight, height (BMI is worked out
 * as they type) and waist. Saved as new readings of this visit; the paper's table follows.
 */
export function SheetVitals({
  action,
  slug,
  patientId,
  encounterId,
  values,
  sex,
  canEdit,
}: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  slug: string;
  patientId: string;
  encounterId: string;
  values: Record<string, number>;
  sex: string;
  canEdit: boolean;
}) {
  const t = useTranslations();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [rhythm, setRhythm] = useState<string>(values.PULSE_RHYTHM === undefined ? "" : String(values.PULSE_RHYTHM));
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const rows = vitalRows((k) => values[k], sex);
  // While typing: the table as it will be (typed values over today's).
  const live = vitalRows((k) => {
    const typed = draft[k]?.trim().replace(",", ".");
    if (k === "PULSE_RHYTHM") return rhythm === "" ? values[k] : Number(rhythm);
    return typed && Number.isFinite(Number(typed)) ? Number(typed) : values[k];
  }, sex);
  const liveBmi = live.find((r) => r.key === "bmi");
  const num = (v: string) => v.replace(".", ",");

  const save = () => {
    setErr(null);
    const fd = new FormData();
    fd.set("$slug", slug);
    fd.set("patientId", patientId);
    fd.set("encounterId", encounterId);
    let any = false;
    for (const f of FIELDS) {
      const v = draft[f.kind]?.trim();
      if (v && v !== String(values[f.kind] ?? "")) {
        fd.set(f.kind, v);
        any = true;
      }
    }
    if (rhythm !== "" && Number(rhythm) !== values.PULSE_RHYTHM) {
      fd.set("PULSE_RHYTHM", rhythm);
      any = true;
    }
    if (!any) return setOpen(false);
    start(async () => {
      try {
        const r = await action({ nonce: 0 }, fd);
        if (!r.ok) {
          const first = Object.values(r.fieldErrors ?? {})[0] ?? r.message;
          return setErr(first ? t(first as never) : t("sheetVitals.failed"));
        }
        setDraft({});
        setOpen(false);
        router.refresh();
      } catch {
        setErr(t("sheetVitals.failed"));
      }
    });
  };

  const chip = (r: VitalRow) => (
    <li key={r.key} className={`inline-flex min-h-7 items-center gap-1 rounded-[6px] px-2 text-[0.78125rem] font-semibold tabular-nums ${r.tone ? TONE_CLASS[r.tone] : "bg-surface-2 text-text"}`} title={r.level ? t(`vitalNorm.level.${r.level}` as never) : undefined}>
      {r.tone ? <span aria-hidden className="text-[0.5625rem]">{TONE_MARK[r.tone]}</span> : null}
      <span className="font-medium">{t(`sheetVitals.short.${r.key}` as never)}</span>
      {r.value ? num(r.value) : t(`vitalNorm.level.${r.level}` as never)}
      {r.level && r.value ? <span className="sr-only">{`, ${t(`vitalNorm.level.${r.level}` as never)}`}</span> : null}
    </li>
  );

  return (
    <div className="contents">
      <div className="contents">
        {rows.length ? <ul className="contents" aria-label={t("vitalNorm.title")}>{rows.filter((r) => r.key !== "height").map(chip)}</ul> : <span className="inline-flex min-h-7 items-center gap-1.5 rounded-[6px] bg-tile px-2 text-[0.78125rem] font-medium text-text-2"><span aria-hidden className="size-1.5 rounded-full bg-text-3" />{t("sheetVitals.none")}</span>}
        {canEdit ? (
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            className="inline-flex min-h-7 items-center gap-1.5 rounded-[6px] border border-accent/25 bg-accent-soft px-2 text-[0.78125rem] font-medium text-accent transition-colors hover:border-accent/60"
          >
            {rows.length ? <Pencil aria-hidden className="size-3.5" /> : <Activity aria-hidden className="size-3.5" />}
            {rows.length ? t("sheetVitals.edit") : t("sheetVitals.add")}
          </button>
        ) : null}
      </div>
      {open ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
          className="basis-full space-y-2 rounded-[10px] border border-border bg-surface-2 p-3"
        >
          <div className="flex flex-wrap items-end gap-2">
            {FIELDS.map((f) => (
              <label key={f.kind} className="flex flex-col gap-0.5 text-[0.75rem] text-text-2">
                <span>{t(`sheetVitals.field.${f.short}` as never)}</span>
                <input
                  name={f.kind}
                  inputMode="decimal"
                  autoComplete="off"
                  value={draft[f.kind] ?? (values[f.kind] !== undefined ? String(values[f.kind]) : "")}
                  onChange={(e) => setDraft((d) => ({ ...d, [f.kind]: e.target.value }))}
                  className={`${f.width} h-9 rounded-[8px] border border-border-strong bg-surface px-2 text-[0.9375rem] tabular-nums`}
                />
              </label>
            ))}
            <fieldset className="flex flex-col gap-0.5 text-[0.75rem] text-text-2">
              <legend className="mb-0.5">{t("vitalNorm.row.rhythm")}</legend>
              <div className="flex gap-1">
                {(["0", "1"] as const).map((v) => (
                  <label key={v} className={`inline-flex h-9 cursor-pointer items-center gap-1 rounded-[8px] border px-2 text-[0.8125rem] font-medium ${rhythm === v ? "border-accent bg-accent-soft text-accent" : "border-border-strong bg-surface text-text"}`}>
                    <input type="radio" name="PULSE_RHYTHM" value={v} checked={rhythm === v} onChange={() => setRhythm(v)} className="sr-only" />
                    {t(`vitalNorm.level.${v === "0" ? "regular" : "irregular"}`)}
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
          {liveBmi ? (
            <p className="text-[0.8125rem]">
              <span className="text-text-2">{t("vitalNorm.row.bmi")}: </span>
              <span className={`rounded-[6px] px-1.5 py-px font-semibold tabular-nums ${liveBmi.tone ? TONE_CLASS[liveBmi.tone] : ""}`}>
                {num(liveBmi.value)} {t("vitalNorm.unit.bmi")} · {liveBmi.level ? t(`vitalNorm.level.${liveBmi.level}` as never) : ""}
              </span>
            </p>
          ) : null}
          {err ? (
            <p role="alert" className="text-[0.8125rem] text-danger">
              {err}
            </p>
          ) : null}
          <div className="flex gap-2">
            <button type="submit" disabled={pending} className="inline-flex min-h-9 items-center gap-1 rounded-[8px] bg-accent-solid px-3 text-[0.875rem] font-semibold text-on-accent disabled:opacity-60">
              <Check aria-hidden className="size-4" /> {t("sheetVitals.save")}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="inline-flex min-h-9 items-center gap-1 rounded-[8px] px-3 text-[0.875rem] text-text-2 hover:bg-surface">
              <X aria-hidden className="size-4" /> {t("common.cancel")}
            </button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
