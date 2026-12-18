"use client";

import { useTranslations } from "next-intl";
import { Check, HeartPulse, Pill, RotateCcw, ShieldAlert, Stethoscope, Activity, User } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { bmi as bmiCalc } from "@/lib/calculators";
import {
  BP_MAX_QUICK,
  BP_YEARS_QUICK,
  COMPLAINT_GROUPS,
  DURATION_QUICK,
  historySuggestions,
  listHas,
  toggleListItem,
  type Complaint,
  type DurationUnit,
  type HistoryAnswers,
} from "@/lib/history-wizard";
import { SubmitButton } from "./ui/form";
import { cx } from "./ui/primitives";

const ease = "transition-[background-color,border-color,color,box-shadow,transform] duration-[var(--dur-quick)] ease-[var(--ease-out)]";
const chipBase = cx(
  "inline-flex min-h-11 cursor-pointer select-none items-center gap-2 rounded-[8px] border px-4 text-[0.875rem] font-medium active:scale-[.97] has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-[var(--focus)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--focus)]",
  ease,
);
const chipOff = "border-border-strong bg-surface text-text hover:bg-surface-2";
const chipOn = "border-accent bg-accent-soft text-accent";
const smallChip = cx(
  "inline-flex min-h-9 cursor-pointer select-none items-center rounded-[8px] border px-3 text-[0.8125rem] font-medium tabular-nums active:scale-[.97] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--focus)]",
  ease,
);
const input = "block h-11 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface-2 px-3.5 text-[0.9375rem] focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]";
const area = "block w-full resize-none [field-sizing:content] rounded-[var(--radius-control)] border border-border-strong bg-surface px-3.5 py-2.5 text-[0.90625rem] leading-relaxed focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]";
const mini = "block h-9 rounded-[var(--radius-control)] border border-border-strong bg-surface-2 px-2.5 text-[0.875rem] tabular-nums focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]";
const labelText = "mb-1.5 block text-[0.8125rem] font-medium text-text-2";

export interface HistoryWizardProps {
  vitals: { systolic?: number; diastolic?: number; weightKg?: number; heightCm?: number };
  existing: string[];
  initial: { diabetes: HistoryAnswers["diabetes"]; smoking: HistoryAnswers["smoking"]; priorMi: boolean; hypertensionYears: string };
}

/** A multi-choice chip (checkbox). */
function Toggle({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode }) {
  return (
    <label className={cx(chipBase, checked ? chipOn : chipOff)}>
      <input type="checkbox" className="sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {checked ? <Check aria-hidden className="size-4 shrink-0" strokeWidth={2.75} /> : null}
      {children}
    </label>
  );
}

/** One answer out of a few (radio); tapping the chosen one again clears it. */
function Choice<V extends string>({ name, value, current, onChange, children }: { name: string; value: V; current: string; onChange: (v: V | "") => void; children: ReactNode }) {
  const on = current === value;
  return (
    <label className={cx(chipBase, on ? chipOn : chipOff)}>
      <input type="radio" name={name} className="sr-only" checked={on} onChange={() => onChange(value)} onClick={() => on && onChange("")} />
      {on ? <Check aria-hidden className="size-4 shrink-0" strokeWidth={2.75} /> : null}
      {children}
    </label>
  );
}

/** A small one-tap value (fills a field). */
function Quick({ pressed, onClick, children }: { pressed: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick} className={cx(smallChip, pressed ? chipOn : "border-border bg-surface-2 text-text-2 hover:border-border-strong hover:text-text")}>
      {children}
    </button>
  );
}

function Section({ n, title, icon, done, children }: { n: number; title: string; icon: ReactNode; done: boolean; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 rounded-[var(--radius-card)] border border-border bg-surface p-5 sm:p-6">
      <legend className="sr-only">{title}</legend>
      <div aria-hidden className="mb-4 flex items-center gap-3">
        <span className={cx("grid size-8 shrink-0 place-items-center rounded-full text-[0.8125rem] font-bold", ease, done ? "bg-accent-solid text-on-accent" : "bg-sunken text-text-2")}>
          {done ? <Check className="size-4" strokeWidth={3} /> : n}
        </span>
        <span className="text-text-3">{icon}</span>
        <h2 className="text-[1rem] font-bold tracking-[-0.01em]">{title}</h2>
      </div>
      <div className="space-y-5">{children}</div>
    </fieldset>
  );
}

/**
 * "Create the history": one screen of one-tap answers on the left, the note
 * writing itself live on the right (editable), suggested diagnoses to tick and
 * one Save. Lives inside a server-action form; Ctrl/⌘ + Enter saves.
 */
export function HistoryWizard({ vitals, existing, initial }: HistoryWizardProps) {
  const t = useTranslations("historyWizard");
  const root = useRef<HTMLDivElement>(null);
  const [complaints, setComplaints] = useState<Complaint[]>([]);
  const [duration, setDuration] = useState("");
  const [unit, setUnit] = useState<DurationUnit>("months");
  const [bp, setBp] = useState<HistoryAnswers["bp"]>(initial.hypertensionYears ? "yes" : "");
  const [years, setYears] = useState(initial.hypertensionYears);
  const [bpMax, setBpMax] = useState("");
  const [meds, setMeds] = useState("");
  const [diabetes, setDiabetes] = useState<HistoryAnswers["diabetes"]>(initial.diabetes);
  const [smoking, setSmoking] = useState<HistoryAnswers["smoking"]>(initial.smoking);
  const [priorMi, setPriorMi] = useState(initial.priorMi);
  const [stroke, setStroke] = useState(false);
  const [heredity, setHeredity] = useState(false);
  const [extra, setExtra] = useState("");
  // Once the doctor edits a text by hand it is no longer rewritten from the answers (until "rebuild").
  const [complaintsEdit, setComplaintsEdit] = useState<string | null>(null);
  const [historyEdit, setHistoryEdit] = useState<string | null>(null);
  const [ticked, setTicked] = useState<string[]>([]);

  // Ctrl/⌘ + Enter (or + S, as on the visit sheet) saves from anywhere on the screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "Enter" || e.key.toLowerCase() === "s") && (e.ctrlKey || e.metaKey) && !e.altKey) {
        e.preventDefault();
        root.current?.closest("form")?.requestSubmit();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const complaintsText = useMemo(() => {
    if (!complaints.length) return "";
    const list = complaints.map((c) => t(`c.${c}`)).join(", ");
    const since = Number(duration) > 0 ? ` ${t(`since.${unit}`, { n: Number(duration) })}` : "";
    return `${list.charAt(0).toUpperCase()}${list.slice(1)}.${since}`;
  }, [complaints, duration, unit, t]);

  const historyText = useMemo(() => {
    const parts: string[] = [];
    if (bp === "yes") parts.push(Number(years) > 0 ? t("h.bpYears", { n: Number(years) }) : t("h.bp"));
    if (bp === "yes" && bpMax.trim()) parts.push(t("h.bpMax", { bp: bpMax.trim() }));
    if (bp === "no") parts.push(t("h.bpNo"));
    if (meds.trim()) parts.push(t("h.meds", { meds: meds.trim() }));
    if (diabetes === "TYPE2") parts.push(t("h.diabetes2"));
    if (diabetes === "TYPE1") parts.push(t("h.diabetes1"));
    if (diabetes === "NO") parts.push(t("h.diabetesNo"));
    if (smoking === "CURRENT") parts.push(t("h.smokes"));
    if (smoking === "FORMER") parts.push(t("h.smokedBefore"));
    if (priorMi) parts.push(t("h.mi"));
    if (stroke) parts.push(t("h.stroke"));
    if (heredity) parts.push(t("h.heredity"));
    if (extra.trim()) parts.push(extra.trim());
    return parts.join(" ");
  }, [bp, years, bpMax, meds, diabetes, smoking, priorMi, stroke, heredity, extra, t]);

  const suggestions = historySuggestions({ complaints, bp, diabetes, smoking, priorMi, stroke, existing, ...vitals });
  // A tick on a suggestion that is no longer offered does not count.
  const chosen = suggestions.filter((c) => ticked.includes(c));

  const done = [complaints.length > 0, bp !== "" || meds.trim() !== "", diabetes !== "" || smoking !== "" || priorMi || stroke || heredity || extra.trim() !== ""];
  const doneCount = done.filter(Boolean).length;

  const bmiNow = bmiCalc({ weightKg: vitals.weightKg, heightCm: vitals.heightCm });
  const today = [
    vitals.systolic && vitals.diastolic ? t("todayBp", { bp: `${vitals.systolic}/${vitals.diastolic}` }) : null,
    bmiNow.ok ? t("todayBmi", { bmi: bmiNow.value.bmi }) : null,
  ].filter(Boolean);

  const toggleComplaint = (c: Complaint, on: boolean) => setComplaints((list) => (on ? [...list, c] : list.filter((x) => x !== c)));
  const medsQuick = t.raw("medsQuick") as string[];
  const complaintsValue = complaintsEdit ?? complaintsText;
  const historyValue = historyEdit ?? historyText;

  return (
    <div ref={root} className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(320px,400px)] lg:items-start">
      {/* Answers carried to the server (the visible chips have no names of their own). */}
      <input type="hidden" name="diabetes" value={diabetes} />
      <input type="hidden" name="smoking" value={smoking} />
      <input type="hidden" name="priorMyocardialInfarction" value={priorMi ? "yes" : ""} />
      <input type="hidden" name="heredity" value={heredity ? "1" : ""} />
      {bp === "yes" ? <input type="hidden" name="hypertensionYears" value={years} /> : null}

      <div className="min-w-0 space-y-4">
        <Section n={1} title={t("complaintsTitle")} icon={<HeartPulse className="size-[18px]" />} done={done[0]!}>
          <div className="space-y-3">
            {COMPLAINT_GROUPS.map((g) => (
              <div key={g.id} className="grid min-w-0 gap-2 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:items-center" role="group" aria-labelledby={`hw-g-${g.id}`}>
                <p id={`hw-g-${g.id}`} className="text-[0.75rem] font-semibold uppercase tracking-[0.04em] text-text-3">
                  {t(`group.${g.id}`)}
                </p>
                <div className="flex flex-wrap gap-2">
                  {g.items.map((c) => (
                    <Toggle key={c} checked={complaints.includes(c)} onChange={(on) => toggleComplaint(c, on)}>
                      {t(`label.${c}`)}
                    </Toggle>
                  ))}
                </div>
              </div>
            ))}
          </div>
          <div className="border-t border-border pt-4">
            <p className={labelText} id="hw-since">
              {t("duration")}
            </p>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-labelledby="hw-since">
              {DURATION_QUICK.map((d) => {
                const on = Number(duration) === d.n && unit === d.unit;
                return (
                  <Quick
                    key={`${d.n}${d.unit}`}
                    pressed={on}
                    onClick={() => {
                      if (on) setDuration("");
                      else {
                        setDuration(String(d.n));
                        setUnit(d.unit);
                      }
                    }}
                  >
                    {t(`short.${d.unit}`, { n: d.n })}
                  </Quick>
                );
              })}
              <span className="mx-1 hidden h-6 w-px bg-border sm:block" aria-hidden />
              <label className="inline-flex items-center gap-1.5">
                <span className="sr-only">{t("durationOther")}</span>
                <input className={cx(mini, "w-16 text-center")} inputMode="numeric" placeholder="…" value={duration} onChange={(e) => setDuration(e.target.value.replace(/\D/g, "").slice(0, 3))} />
              </label>
              <label>
                <span className="sr-only">{t("durationUnit")}</span>
                <select className={mini} value={unit} onChange={(e) => setUnit(e.target.value as DurationUnit)}>
                  {(["days", "weeks", "months", "years"] as const).map((u) => (
                    <option key={u} value={u}>
                      {t(`unit.${u}`)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        </Section>

        <Section n={2} title={t("bpTitle")} icon={<Activity className="size-[18px]" />} done={done[1]!}>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t("bpTitle")}>
            {(["yes", "no"] as const).map((v) => (
              <Choice key={v} name="hw-bp" value={v} current={bp} onChange={setBp}>
                {t(`bp.${v}`)}
              </Choice>
            ))}
          </div>
          {bp === "yes" ? (
            <div className="grid gap-4 animate-rise sm:grid-cols-2">
              <div className="min-w-0">
                <label htmlFor="hw-years" className={labelText}>
                  {t("bpYears")}
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {BP_YEARS_QUICK.map((n) => (
                    <Quick key={n} pressed={Number(years) === n} onClick={() => setYears(Number(years) === n ? "" : String(n))}>
                      {t("short.years", { n })}
                    </Quick>
                  ))}
                  <input id="hw-years" className={cx(mini, "w-16 text-center")} inputMode="numeric" placeholder="…" value={years} onChange={(e) => setYears(e.target.value.replace(/\D/g, "").slice(0, 2))} />
                </div>
              </div>
              <div className="min-w-0">
                <label htmlFor="hw-max" className={labelText}>
                  {t("bpMax")}
                </label>
                <div className="flex flex-wrap items-center gap-1.5">
                  {BP_MAX_QUICK.map((v) => (
                    <Quick key={v} pressed={bpMax === v} onClick={() => setBpMax(bpMax === v ? "" : v)}>
                      {v}
                    </Quick>
                  ))}
                  <input id="hw-max" className={cx(mini, "w-24 text-center")} placeholder="…/…" value={bpMax} onChange={(e) => setBpMax(e.target.value.slice(0, 12))} />
                </div>
              </div>
            </div>
          ) : null}
          <div>
            <label htmlFor="hw-meds" className={cx(labelText, "flex items-center gap-1.5")}>
              <Pill aria-hidden className="size-3.5" />
              {t("meds")}
            </label>
            <input id="hw-meds" className={input} placeholder={t("medsPlaceholder")} value={meds} onChange={(e) => setMeds(e.target.value.slice(0, 300))} />
            <div className="mt-2 flex flex-wrap gap-1.5">
              {medsQuick.map((m) => (
                <Quick key={m} pressed={listHas(meds, m)} onClick={() => setMeds((v) => toggleListItem(v, m).slice(0, 300))}>
                  {m}
                </Quick>
              ))}
            </div>
          </div>
        </Section>

        <Section n={3} title={t("riskTitle")} icon={<ShieldAlert className="size-[18px]" />} done={done[2]!}>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="min-w-0">
              <p className={labelText} id="hw-dm">
                {t("diabetes")}
              </p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby="hw-dm">
                {(["NO", "TYPE2", "TYPE1", "OTHER"] as const).map((v) => (
                  <Choice key={v} name="hw-dm" value={v} current={diabetes} onChange={setDiabetes}>
                    {t(`diabetesOpt.${v}`)}
                  </Choice>
                ))}
              </div>
            </div>
            <div className="min-w-0">
              <p className={labelText} id="hw-smoke">
                {t("smoking")}
              </p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-labelledby="hw-smoke">
                {(["NEVER", "FORMER", "CURRENT"] as const).map((v) => (
                  <Choice key={v} name="hw-smoke" value={v} current={smoking} onChange={setSmoking}>
                    {t(`smokingOpt.${v}`)}
                  </Choice>
                ))}
              </div>
            </div>
          </div>
          <div>
            <p className={labelText} id="hw-past">
              {t("pastTitle")}
            </p>
            <div className="flex flex-wrap gap-2" role="group" aria-labelledby="hw-past">
              <Toggle checked={priorMi} onChange={setPriorMi}>
                {t("label.priorMi")}
              </Toggle>
              <Toggle checked={stroke} onChange={setStroke}>
                {t("label.stroke")}
              </Toggle>
              <Toggle checked={heredity} onChange={setHeredity}>
                {t("label.heredity")}
              </Toggle>
            </div>
          </div>
          <div>
            <label htmlFor="hw-extra" className={labelText}>
              {t("extra")}
            </label>
            <input id="hw-extra" className={input} value={extra} onChange={(e) => setExtra(e.target.value.slice(0, 500))} />
          </div>
        </Section>
      </div>

      <aside className="h-fit min-w-0 lg:sticky lg:top-[calc(var(--bar-h)+1rem)]" aria-label={t("previewTitle")}>
        <div className="flex flex-col overflow-clip rounded-[var(--radius-card)] border border-border bg-surface lg:max-h-[calc(100dvh-var(--bar-h)-2rem)]">
          <div className="shrink-0 space-y-3 border-b border-border bg-surface-2 px-5 py-4">
            <div className="flex items-center justify-between gap-3">
              <p className="flex items-center gap-2 text-[0.9375rem] font-bold">
                <Stethoscope aria-hidden className="size-[18px] text-text-3" />
                {t("previewTitle")}
              </p>
              <span className="shrink-0 text-[0.78125rem] font-semibold tabular-nums text-text-2">{t("progress", { done: doneCount, total: done.length })}</span>
            </div>
            <div aria-hidden className="flex gap-1">
              {done.map((d, i) => (
                <span key={i} className={cx("h-1.5 flex-1 rounded-full transition-colors duration-[var(--dur-panel)]", d ? "bg-accent" : "bg-sunken")} />
              ))}
            </div>
            {today.length ? (
              <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.78125rem] text-text-2">
                <User aria-hidden className="size-3.5" />
                <span className="font-medium">{t("today")}</span>
                {today.map((x) => (
                  <span key={x} className="rounded-[6px] bg-surface px-2 py-0.5 font-semibold tabular-nums text-text">
                    {x}
                  </span>
                ))}
              </p>
            ) : null}
          </div>

          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-inset focus-visible:ring-[var(--focus)]" tabIndex={0} aria-label={t("previewTitle")}>
            <PreviewField id="hw-ct" name="complaintsText" label={t("complaintsText")} rows={2} value={complaintsValue} edited={complaintsEdit !== null} onChange={setComplaintsEdit} onRebuild={() => setComplaintsEdit(null)} empty={t("previewEmpty")} rebuild={t("rebuild")} />
            <PreviewField id="hw-ht" name="historyText" label={t("historyText")} rows={4} value={historyValue} edited={historyEdit !== null} onChange={setHistoryEdit} onRebuild={() => setHistoryEdit(null)} empty={t("previewEmpty")} rebuild={t("rebuild")} />

            <div className="border-t border-border pt-4" role="group" aria-labelledby="hw-dx">
              <p id="hw-dx" className="flex items-center gap-2 text-[0.875rem] font-bold">
                {t("dxTitle")}
              </p>
              <p className="mb-2.5 mt-0.5 text-[0.78125rem] text-text-3">{t("dxHint")}</p>
              {suggestions.length === 0 ? (
                <p className="rounded-[var(--radius-control)] border border-dashed border-border-strong px-3 py-3 text-[0.8125rem] text-text-3">{t("dxNone")}</p>
              ) : (
                <ul className="space-y-1.5">
                  {suggestions.map((code) => {
                    const on = chosen.includes(code);
                    const label = t(`dx.${code.replace(".", "_")}`);
                    return (
                      <li key={code} className="animate-rise">
                        <label className={cx("flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-control)] border px-3 py-2 has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-[var(--focus)]", ease, on ? chipOn : "border-border bg-surface hover:bg-surface-2")}>
                          <input type="checkbox" name="dx" value={`${code}|${label}`} className="sr-only" checked={on} onChange={(e) => setTicked((l) => (e.target.checked ? [...l, code] : l.filter((x) => x !== code)))} />
                          <span aria-hidden className={cx("grid size-5 shrink-0 place-items-center rounded-[6px] border", on ? "border-accent-solid bg-accent-solid text-on-accent" : "border-border-strong")}>
                            {on ? <Check className="size-3.5" strokeWidth={3} /> : null}
                          </span>
                          <span className="font-mono text-[0.78125rem] text-text-2">{code}</span>
                          <span className="min-w-0 flex-1 text-[0.875rem] text-text">{label}</span>
                          {on && chosen[0] === code ? <span className="shrink-0 rounded-[6px] bg-accent-solid px-2 py-0.5 text-[0.6875rem] font-bold uppercase tracking-[0.04em] text-on-accent">{t("dxPrimary")}</span> : null}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>

          <div className="hidden shrink-0 space-y-2 border-t border-border bg-surface px-5 py-4 lg:block">
            <SubmitButton full pendingLabel={t("saving")}>
              {t("save")}
            </SubmitButton>
            <p className="hidden text-center text-[0.75rem] text-text-3 lg:block">{t("shortcut")}</p>
          </div>
        </div>
      </aside>

      {/* Phone and tablet: Save always at hand above the tab bar. */}
      <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-20 lg:hidden">
        <div className="flex items-center gap-3 rounded-[8px] border border-border bg-surface p-1.5 pl-4 shadow-pop">
          <span className="shrink-0 text-[0.8125rem] font-semibold tabular-nums text-text-2">{t("progress", { done: doneCount, total: done.length })}</span>
          <SubmitButton full pendingLabel={t("saving")}>
            {t("save")}
          </SubmitButton>
        </div>
      </div>
    </div>
  );
}

function PreviewField({ id, name, label, rows, value, edited, onChange, onRebuild, empty, rebuild }: { id: string; name: string; label: string; rows: number; value: string; edited: boolean; onChange: (v: string) => void; onRebuild: () => void; empty: string; rebuild: string }) {
  return (
    <div>
      <div className="mb-1.5 flex min-h-6 items-center justify-between gap-2">
        <label htmlFor={id} className="text-[0.8125rem] font-semibold text-text-2">
          {label}
        </label>
        {edited ? (
          <button type="button" onClick={onRebuild} className="inline-flex min-h-6 items-center gap-1 rounded-[6px] px-2 text-[0.75rem] font-medium text-accent hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--focus)]">
            <RotateCcw aria-hidden className="size-3" />
            {rebuild}
          </button>
        ) : null}
      </div>
      <textarea id={id} name={name} rows={rows} className={area} placeholder={empty} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
