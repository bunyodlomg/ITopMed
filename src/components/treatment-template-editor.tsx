"use client";

import { ArrowDown, ArrowUp, ChevronDown, Pencil, Pill, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQuickToLine } from "@/components/rx-quick-write";
import { useFormResult } from "@/components/ui/form";
import { buttonClass, cx } from "@/components/ui/primitives";
import { useMedicineBase } from "@/components/use-medicine-base";
import { findMedicines, medicineLabel, medicineQuickLine } from "@/lib/medicines";
import { parseQuickLines, quickNameTyped, type QuickLine } from "@/lib/rx-quick";
import { parseTimes } from "@/lib/rx-schedule";
import { schemeLines, type RxSchemeContent, type RxSchemeItem } from "@/lib/rx-scheme";

type Row = Required<RxSchemeItem> & { key: number };
const FIELDS = ["drug", "inn", "dose", "frequency", "times", "durationDays", "instructions", "route"] as const;

const input = "h-10 w-full min-w-0 rounded-[8px] border border-border-strong bg-surface px-3 text-[0.9375rem] text-text focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]";
const area = cx(input, "h-auto resize-y py-2 leading-relaxed");

/** A row the prescription cannot do without these. */
const incomplete = (r: RxSchemeItem) => !r.drug.trim() || !r.dose.trim() || !r.frequency.trim();
const bare = (it: Partial<RxSchemeItem>) => Object.fromEntries(FIELDS.map((k) => [k, it[k] ?? ""])) as Required<RxSchemeItem>;
const joined = (...parts: string[]) => parts.map((x) => x.trim()).filter(Boolean).join("\n");

/**
 * A treatment template in three steps, the way the doctor thinks of it: the diagnosis, the medicines,
 * the recommendations. The diagnosis names the template until another name is typed. The treatment is
 * written in one box as on paper (or pasted from Word); under it every line is shown as it was understood,
 * before anything is added. What is still in the box when the template is saved is saved with it.
 * The form gets the medicines as the template's text lines (see src/lib/rx-scheme.ts).
 */
export function TreatmentTemplateEditor({ slug, name: initialName, initial, tabletWord, more, moreOpen }: { slug: string; name: string; initial: RxSchemeContent; tabletWord: string; /** Rarely needed fields (specialty, service). */ more: ReactNode; moreOpen: boolean }) {
  const t = useTranslations("clinic.rx");
  const te = useTranslations("templates.editor");
  const ts = useTranslations("visitSheet");
  const tAll = useTranslations();
  const id = useId();
  const next = useRef(initial.items.length);
  const [typedName, setName] = useState<string | null>(initialName || null);
  const [dx, setDx] = useState(initial.dxPrimary ?? "");
  const [dx2, setDx2] = useState(initial.dxSecondary ?? "");
  const [dx3, setDx3] = useState(initial.dxComplication ?? "");
  const [plan, setPlan] = useState(initial.plan ?? "");
  const [rows, setRows] = useState<Row[]>(() => initial.items.map((it, i) => ({ ...bare(it), key: i })));
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState("");
  const [touched, setTouched] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const { items: base, load } = useMedicineBase(slug);
  const toLine = useQuickToLine(tabletWord);
  const result = useFormResult();
  const errorOf = (field: string) => {
    const e = result.fieldErrors?.[field];
    return e ? (
      <p role="alert" id={`${id}-${field}-error`} className="text-[0.8125rem] font-medium text-danger">
        {tAll(e as never, result.messageValues as never)}
      </p>
    ) : null;
  };

  const name = typedName ?? dx.split("\n")[0]!.trim().slice(0, 120);
  const understood = parseQuickLines(text);
  const medsOf = (lines: QuickLine[]) => lines.flatMap((p) => (p.kind === "rx" ? [bare(toLine(p.rx))] : []));
  const adviceOf = (lines: QuickLine[]) => lines.flatMap((p) => (p.kind === "advice" ? [p.text] : []));
  const say = (r: RxSchemeItem) => [r.dose, r.frequency, r.times, r.durationDays ? te("forDays", { count: Number(r.durationDays) || 0 }) : "", r.route, r.instructions].filter(Boolean).join(" · ");

  // The line being written (the last one) asks the clinic's base for names.
  const lastLine = text.split("\n").at(-1)!;
  const asked = lastLine.trim() === chosen ? null : quickNameTyped(lastLine);
  const offered = asked && base ? findMedicines(base, asked, 8, !asked.includes(" ")) : [];

  // Leaving with something unsaved asks first; a saved or untouched template does not.
  const saving = useRef(false);
  useEffect(() => {
    if (!touched) return;
    const ask = (e: BeforeUnloadEvent) => {
      if (!saving.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [touched]);
  // Refused by the server: still unsaved, so leaving asks again.
  useEffect(() => {
    saving.current = false;
  }, [result]);
  const [seen, setSeen] = useState(result.nonce);
  if (result.nonce !== seen) {
    setSeen(result.nonce);
    if (result.ok) {
      // Saved together with what was still in the box: now it stands in the list, as it was stored.
      const fresh = medsOf(understood);
      if (understood.length) {
        setRows((old) => [...old, ...fresh.map((m, i) => ({ ...m, key: -(result.nonce ?? 0) - i }))]);
        setPlan((old) => joined(old, ...adviceOf(understood)));
        setText("");
      }
      setTouched(false);
    }
  }

  const change = (key: number, patch: Partial<Row>) => setRows((old) => old.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const toggle = (key: number) =>
    setOpen((old) => {
      const out = new Set(old);
      if (!out.delete(key)) out.add(key);
      return out;
    });
  const move = (i: number, by: number) =>
    setRows((old) => {
      const out = [...old];
      const [r] = out.splice(i, 1);
      out.splice(i + by, 0, r!);
      return out;
    });
  const add = () => {
    if (!understood.length) return;
    const fresh = medsOf(understood).map((m) => ({ ...m, key: next.current++ }));
    setRows((old) => [...old, ...fresh]);
    setPlan((old) => joined(old, ...adviceOf(understood)));
    setText("");
    setChosen("");
    box.current?.focus();
  };
  /** A line read as advice that is a medicine after all ("Konkor" with nothing else): a row, open to be finished.
   *  The medicines around it go with it, so that the order written stays. */
  const asMedicine = (at: number) => {
    const fresh: Row[] = [];
    const rest: string[] = [];
    understood.forEach((p, i) => {
      if (p.kind === "rx") fresh.push({ ...bare(toLine(p.rx)), key: next.current++ });
      else if (i !== at) rest.push(p.source);
      else {
        const key = next.current++;
        fresh.push({ ...bare({ drug: p.text.slice(0, 200), dose: `1 ${tabletWord}`, frequency: t("perDay", { count: 1 }) }), key });
        setOpen((old) => new Set(old).add(key));
      }
    });
    setRows((old) => [...old, ...fresh]);
    setText(rest.join("\n"));
  };

  // The text format keeps a cell on one line, between bars.
  const cell = (v: string) => v.replace(/\s*[|\r\n]+\s*/g, ", ").trim();
  const value = schemeLines({ items: [...rows, ...medsOf(understood)].map((r) => Object.fromEntries(FIELDS.map((k) => [k, cell(r[k])])) as Required<RxSchemeItem>) });

  const field = (r: Row, k: (typeof FIELDS)[number], label: string, className: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}, onText?: (v: string) => void) => (
    <div className={cx("space-y-1", className)}>
      <label htmlFor={`${id}-${r.key}-${k}`} className="block text-[0.8125rem] text-text-2">
        {label}
      </label>
      <input id={`${id}-${r.key}-${k}`} value={r[k]} onChange={(e) => (onText ? onText(e.target.value) : change(r.key, { [k]: e.target.value }))} className={input} {...extra} />
    </div>
  );
  const icon = "grid size-9 shrink-0 place-items-center rounded-[8px] text-text-2 hover:bg-chip hover:text-text disabled:opacity-30";
  const step = (n: number, title: string) => (
    <h2 className="flex items-center gap-2.5 text-[1.0625rem] font-semibold">
      <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-[0.875rem] text-accent">
        {n}
      </span>
      {title}
    </h2>
  );
  const optional = <span className="font-normal text-text-2">({tAll("common.optional")})</span>;

  return (
    <div className="space-y-8" onChange={() => setTouched(true)} onClick={(e) => { if ((e.target as HTMLElement).closest("button[type=button]")) setTouched(true); }} ref={(el) => { const form = el?.closest("form"); if (!form) return; const on = () => { saving.current = true; }; form.addEventListener("submit", on); return () => form.removeEventListener("submit", on); }}>
      <section className="space-y-3">
        {step(1, te("stepDx"))}
        <div className="space-y-1.5">
          <label htmlFor={`${id}-dx`} className="block text-[0.875rem] font-medium">
            {ts("dxPrimary")}
          </label>
          <textarea id={`${id}-dx`} name="dxPrimary" rows={2} value={dx} maxLength={2000} placeholder={te("dxPlaceholder")} onChange={(e) => setDx(e.target.value)} className={cx(area, "min-h-16")} />
          {errorOf("dxPrimary")}
        </div>
        <div className="space-y-1.5">
          <label htmlFor={`${id}-name`} className="block text-[0.875rem] font-medium">
            {tAll("templates.name")}
          </label>
          <input id={`${id}-name`} name="name" value={name} maxLength={120} required minLength={2} autoComplete="off" aria-describedby={`${id}-name-hint`} onChange={(e) => setName(e.target.value)} className={input} />
          <p id={`${id}-name-hint`} className="text-[0.8125rem] text-text-2">
            {te("nameHint")}
          </p>
          {errorOf("name")}
        </div>
      </section>

      <section className="space-y-3">
        {step(2, te("meds"))}
        <input type="hidden" name="schemeText" value={value} />
        {rows.length ? (
          <ol className="divide-y divide-border rounded-[10px] border border-border-strong">
            {rows.map((r, i) => {
              const edit = open.has(r.key) || incomplete(r) || Boolean(result.fieldErrors?.schemeText);
              return (
                <li key={r.key} className="p-3">
                  <div className="flex items-start gap-1">
                    <span aria-hidden className="w-7 shrink-0 pt-1.5 font-semibold tabular-nums">
                      {i + 1}.
                    </span>
                    <div className="min-w-0 flex-1 pt-1.5">
                      <p className="break-words text-[0.9375rem] font-semibold">{r.drug || "—"}</p>
                      <p className="break-words text-[0.875rem] text-text-2">{say(r)}</p>
                    </div>
                    <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={te("up", { name: r.drug })} className={cx(icon, "max-sm:hidden")}>
                      <ArrowUp aria-hidden className="size-4" />
                    </button>
                    <button type="button" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={te("down", { name: r.drug })} className={cx(icon, "max-sm:hidden")}>
                      <ArrowDown aria-hidden className="size-4" />
                    </button>
                    <button type="button" aria-expanded={edit} onClick={() => toggle(r.key)} aria-label={te("edit", { name: r.drug })} title={te("edit", { name: r.drug })} className={icon}>
                      <Pencil aria-hidden className="size-4" />
                    </button>
                    <button type="button" onClick={() => setRows((old) => old.filter((x) => x.key !== r.key))} aria-label={te("remove", { name: r.drug })} title={te("remove", { name: r.drug })} className={cx(icon, "hover:bg-danger-soft hover:text-danger")}>
                      <X aria-hidden className="size-4" />
                    </button>
                  </div>
                  {edit ? (
                    <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1.4fr_1.2fr_0.7fr] sm:pl-8">
                      {/* Another name is another medicine: the old international name must not stay with it. */}
                      {field(r, "drug", te("drug"), "col-span-2 sm:col-span-4", { required: true, maxLength: 200 }, (v) => change(r.key, { drug: v, inn: "" }))}
                      {field(r, "dose", te("dose"), "", { required: true, maxLength: 100 })}
                      {field(r, "frequency", te("frequency"), "", { required: true, maxLength: 120 })}
                      {field(r, "times", te("times"), "", { placeholder: "08:00, 20:00", maxLength: 80 }, (v) => {
                        const n = parseTimes(v).length;
                        change(r.key, { times: v, ...(n && n !== parseTimes(r.times).length ? { frequency: t("perDay", { count: n }) } : {}) });
                      })}
                      {field(r, "durationDays", te("days"), "", { inputMode: "numeric", maxLength: 4 })}
                      {field(r, "instructions", te("note"), "col-span-2 sm:col-span-3", { maxLength: 1000 })}
                      {field(r, "route", te("route"), "max-sm:col-span-2", { maxLength: 60 })}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : null}
        {errorOf("schemeText")}
        <div className="space-y-2 rounded-[10px] border border-dashed border-border-strong p-3">
          <label htmlFor={`${id}-new`} className="block text-[0.875rem] font-medium">
            {te(rows.length ? "addMore" : "bulk")}
          </label>
          <p id={`${id}-new-hint`} className="text-[0.8125rem] text-text-2">
            {te("bulkHint")}
          </p>
          <textarea
            ref={box}
            id={`${id}-new`}
            aria-describedby={`${id}-new-hint`}
            rows={4}
            value={text}
            autoComplete="off"
            spellCheck={false}
            placeholder={te("bulkPlaceholder")}
            onFocus={() => void load()}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
              e.preventDefault();
              add();
            }}
            className={cx(area, "min-h-28")}
          />
          {offered.length ? (
            <ul tabIndex={0} aria-label={t("fromBase")} className="max-h-56 space-y-0.5 overflow-y-auto rounded-[8px] bg-accent-soft/40 p-1.5">
              {offered.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => {
                      const line = medicineQuickLine(m);
                      setChosen(line);
                      setText(`${text.slice(0, text.length - lastLine.length)}${line} `);
                      box.current?.focus();
                    }}
                    className="block min-h-9 w-full rounded-[8px] px-2 py-1 text-left hover:bg-surface"
                  >
                    <span className="break-words text-[0.875rem] font-semibold">{medicineLabel(m)}</span>
                    {m.inn ? <span className="text-[0.8125rem] text-text-2"> ({m.inn})</span> : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {understood.length ? (
            <div className="space-y-2 rounded-[8px] bg-surface-2 p-3">
              <p className="text-[0.8125rem] font-medium text-text-2">{te("understood")}</p>
              <ul className="space-y-1.5" aria-live="polite">
                {understood.map((p, i) => {
                  const m = p.kind === "rx" ? toLine(p.rx) : null;
                  return (
                    <li key={i} className="flex flex-wrap items-baseline gap-x-2 text-[0.875rem]">
                      {m ? (
                        <span className="min-w-0 break-words">
                          <Pill aria-hidden className="mr-1.5 inline size-3.5 text-accent" />
                          <span className="font-semibold">{m.drug}</span> <span className="text-text-2">{say(m)}</span>
                        </span>
                      ) : (
                        <>
                          <span className="min-w-0 break-words">
                            <span className="text-text-2">{te("asAdvice")}</span> {p.kind === "advice" ? p.text : ""}
                          </span>
                          <button type="button" onClick={() => asMedicine(i)} className="min-h-7 rounded-[6px] px-1.5 text-[0.8125rem] font-medium text-accent hover:bg-accent-soft">
                            {te("isMedicine")}
                          </button>
                        </>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
          <button type="button" onClick={add} disabled={!understood.length} className={buttonClass("secondary", "md")}>
            <Plus aria-hidden className="size-4" /> {te("addButton")}
          </button>
        </div>
      </section>

      <section className="space-y-3">
        {step(3, ts("plan"))}
        <label htmlFor={`${id}-plan`} className="block text-[0.8125rem] text-text-2">
          {te("planHint")} {optional}
        </label>
        <textarea id={`${id}-plan`} rows={4} value={plan} placeholder={te("planPlaceholder")} onChange={(e) => setPlan(e.target.value)} className={cx(area, "min-h-24")} />
        <input type="hidden" name="plan" value={joined(plan, ...adviceOf(understood))} />
        {errorOf("plan")}
      </section>

      <details open={moreOpen || undefined} className="group rounded-[10px] border border-border">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-[0.875rem] font-medium [&::-webkit-details-marker]:hidden">
          <ChevronDown aria-hidden className="size-4 text-text-2 transition-transform group-open:rotate-180" />
          {te("more")}
        </summary>
        <div className="space-y-4 border-t border-border p-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {([["dxSecondary", dx2, setDx2], ["dxComplication", dx3, setDx3]] as const).map(([k, v, set]) => (
              <div key={k} className="space-y-1.5">
                <label htmlFor={`${id}-${k}`} className="block text-[0.875rem] font-medium">
                  {ts(k)}
                </label>
                <textarea id={`${id}-${k}`} name={k} rows={2} maxLength={2000} value={v} onChange={(e) => set(e.target.value)} className={cx(area, "min-h-16")} />
                {errorOf(k)}
              </div>
            ))}
          </div>
          {more}
        </div>
      </details>
    </div>
  );
}
