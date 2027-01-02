"use client";

import { ChevronDown, Pill, Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuickToLine } from "@/components/rx-quick-write";
import { useFormResult } from "@/components/ui/form";
import { cx } from "@/components/ui/primitives";
import { useMedicineBase } from "@/components/use-medicine-base";
import { findMedicines, medicineLabel, medicineQuickLine } from "@/lib/medicines";
import { rxDrugLabel } from "@/lib/rx";
import { parseQuickLine, quickNameTyped } from "@/lib/rx-quick";
import { schemeLines, type RxSchemeContent, type RxSchemeItem } from "@/lib/rx-scheme";
import { readsAsMedicine, readTreatment, rememberLine, treatmentText, type TreatmentMemory } from "@/lib/template-text";
import { drugKey, type RxLine } from "@/lib/treatment-assist";

const FIELDS = ["drug", "inn", "dose", "frequency", "times", "durationDays", "instructions", "route"] as const;
const box = "w-full min-w-0 rounded-[8px] border border-border-strong bg-surface px-3 text-text placeholder:text-text-3 focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)] disabled:bg-sunken";
const area = cx(box, "block resize-y py-2.5 leading-relaxed");
const firstLine = (s: string) => s.split("\n")[0]!.trim().slice(0, 120);
const NONE: never[] = [];

/**
 * A treatment template written like the paper: the diagnosis and, under it, the treatment - one line for
 * each medicine or advice. That is all there is to fill in. Under the text stands how every line was
 * understood; the doctor's own medicines are put in by one tap, whole. The template is named by its
 * diagnosis; another name and the rarely needed fields are folded away. A stored template opens as the
 * same text, and lines nobody touched stay exactly as they were stored (src/lib/template-text.ts).
 */
export function TreatmentTemplateEditor({ slug, name: initialName, initial, mine = NONE, tabletWord, more, moreOpen, isNew }: { slug: string; name: string; initial: RxSchemeContent; /** Every medicine this doctor has prescribed, as last written, most used first. */ mine?: RxLine[]; tabletWord: string; /** Specialty and service. */ more: ReactNode; moreOpen: boolean; isNew: boolean }) {
  const t = useTranslations("clinic.rx");
  const te = useTranslations("templates.editor");
  const ts = useTranslations("visitSheet");
  const tAll = useTranslations();
  const id = useId();
  const toLine = useQuickToLine(tabletWord);
  const read = (line: string) => {
    const q = parseQuickLine(line);
    return q?.kind === "rx" ? toLine(q.rx) : null;
  };
  const [stored] = useState(() => treatmentText(initial.items, initial.plan ?? "", read));
  const [text, setText] = useState(stored.text);
  const [memory, setMemory] = useState<TreatmentMemory>(stored);
  const [dx, setDx] = useState(initial.dxPrimary ?? "");
  const [dx2, setDx2] = useState(initial.dxSecondary ?? "");
  const [dx3, setDx3] = useState(initial.dxComplication ?? "");
  // A name that was only the diagnosis goes on following it.
  const [typedName, setName] = useState<string | null>(initialName && initialName !== firstLine(initial.dxPrimary ?? "") ? initialName : null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const [chosen, setChosen] = useState("");
  const { items: base, load } = useMedicineBase(slug);

  const lines = readTreatment(text, read, memory, (count) => t("perDay", { count }));
  const meds = lines.flatMap((l) => (l.kind === "rx" ? [l.line] : []));
  const advice = lines.flatMap((l) => (l.kind === "advice" ? [l.text] : []));
  const name = typedName ?? (firstLine(dx) || (meds[0]?.drug ?? "").slice(0, 120));
  // The text format keeps a cell on one line, between bars.
  const cell = (v: string) => v.replace(/\s*[|\r\n]+\s*/g, ", ").trim();
  const value = schemeLines({ items: meds.map((m) => Object.fromEntries(FIELDS.map((k) => [k, cell(m[k])])) as Required<RxSchemeItem>) });
  const say = (l: RxLine) => [l.dose, l.frequency, l.times, l.durationDays ? te("forDays", { count: Number(l.durationDays) || 0 }) : "", l.route, l.instructions].filter(Boolean).join(" · ");

  // The line being written asks for names: the doctor's own medicines first, then the clinic's base.
  const from = text.lastIndexOf("\n", Math.max(0, caret - 1)) + 1;
  const to = text.indexOf("\n", from) < 0 ? text.length : text.indexOf("\n", from);
  const current = text.slice(from, to);
  const asked = current.trim() === chosen ? null : quickNameTyped(current);
  const ownNames = useMemo(() => mine.map((l, i) => ({ name: l.drug, strength: null, inn: l.inn || null, drugGroup: null, manufacturer: null, usageCount: Math.max(0, 50 - i), line: l })), [mine]);
  const own = asked ? findMedicines(ownNames, asked, 6, !asked.includes(" ")).map((x) => x.line) : [];
  const ownKeys = new Set(own.map(drugKey));
  const offered = asked && base ? findMedicines(base, asked, 8, !asked.includes(" ") && !own.length).filter((m) => !ownKeys.has(drugKey({ drug: medicineLabel(m) }))) : [];
  const written = new Set(meds.map(drugKey));
  const often = mine.filter((l) => !written.has(drugKey(l))).slice(0, 10);

  // Asked only where it can be wrong: not beside a medicine the doctor or the clinic has, nor a long sentence.
  const known = useMemo(() => new Set([...mine.map(drugKey), ...(base ?? []).map((m) => drugKey({ drug: medicineLabel(m) }))]), [mine, base]);
  const unsure = (l: (typeof lines)[number]) => (l.kind === "rx" ? !known.has(drugKey(l.line)) && !stored.picked.some((p) => p.line.drug === l.line.drug) : l.text.split(/\s+/).length <= 4);

  const [touched, setTouched] = useState(false);
  const write = (next: string) => {
    setText(next);
    setTouched(true);
  };
  const place = (next: string, at: number) => {
    write(next);
    setCaret(at);
    requestAnimationFrame(() => {
      field.current?.focus();
      field.current?.setSelectionRange(at, at);
    });
  };
  /** One of the doctor's own medicines, whole: in place of the line being written, or as a new line. */
  const takeOwn = (l: RxLine, instead: boolean) => {
    const p = rememberLine(l, read);
    setMemory((old) => ({ ...old, picked: [...old.picked.filter((x) => x.text !== p.text), p] }));
    setChosen(p.text);
    if (instead) return place(`${text.slice(0, from)}${p.text}${text.slice(to)}`, from + p.text.length);
    const before = text.trimEnd();
    const next = `${before}${before ? "\n" : ""}${p.text}\n`;
    place(next, next.length);
  };
  /** The other reading of a line: advice that looks like a medicine, or a bare name that is one. */
  const turn = (source: string, toAdvice: boolean) => {
    if (toAdvice) setMemory((old) => ({ ...old, advice: [...old.advice, source] }));
    else {
      setMemory((old) => ({ ...old, advice: old.advice.filter((a) => a !== source) }));
      if (!readsAsMedicine(source)) write(text.split("\n").map((l) => (l.trim().endsWith(source) ? `${l.trimEnd()} 1 ${tabletWord}` : l)).join("\n"));
    }
    setTouched(true);
  };

  // The box is as tall as what is written in it.
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);

  const result = useFormResult();
  // Leaving with something unsaved asks first; a template saved or never touched does not.
  const [seen, setSeen] = useState(result.nonce);
  if (result.nonce !== seen) {
    setSeen(result.nonce);
    if (result.ok) setTouched(false);
  }
  const saving = useRef(false);
  useEffect(() => {
    saving.current = false;
  }, [result]);
  useEffect(() => {
    if (!touched) return;
    const form = field.current?.closest("form");
    const send = () => {
      saving.current = true;
    };
    const ask = (e: BeforeUnloadEvent) => {
      if (!saving.current) e.preventDefault();
    };
    form?.addEventListener("submit", send);
    window.addEventListener("beforeunload", ask);
    return () => {
      form?.removeEventListener("submit", send);
      window.removeEventListener("beforeunload", ask);
    };
  }, [touched]);

  const errorOf = (key: string) => {
    const e = result.fieldErrors?.[key];
    return e ? (
      <p role="alert" className="text-[0.8125rem] font-medium text-danger">
        {tAll(e as never, result.messageValues as never)}
      </p>
    ) : null;
  };
  const foldedError = ["name", "dxSecondary", "dxComplication", "specialty", "serviceId"].some((k) => result.fieldErrors?.[k]);
  const label = "block text-[1rem] font-semibold";
  const small = "min-h-8 rounded-[6px] px-2 text-[0.8125rem] font-medium text-accent hover:bg-accent-soft";

  return (
    <div className="space-y-6" onChange={() => setTouched(true)}>
      <input type="hidden" name="schemeText" value={value} />
      <input type="hidden" name="plan" value={advice.join("\n")} />

      <div className="space-y-1.5">
        <label htmlFor={`${id}-dx`} className={label}>
          {ts("dxPrimary")}
        </label>
        <textarea id={`${id}-dx`} name="dxPrimary" rows={2} value={dx} maxLength={2000} autoFocus={isNew} required={!initial.items.length} placeholder={te("dxPlaceholder")} onChange={(e) => setDx(e.target.value)} className={cx(area, "text-[1rem]")} />
        {errorOf("dxPrimary")}
      </div>

      <div className="space-y-2">
        <label htmlFor={`${id}-text`} className={label}>
          {te("treatment")}
        </label>
        <p id={`${id}-hint`} className="text-[0.875rem] text-text-2">
          {te("bulkHint")}
        </p>
        <textarea
          ref={field}
          id={`${id}-text`}
          aria-describedby={`${id}-hint`}
          rows={6}
          value={text}
          autoComplete="off"
          spellCheck={false}
          placeholder={te("bulkPlaceholder")}
          onFocus={() => void load()}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onChange={(e) => {
            write(e.target.value);
            setCaret(e.target.selectionStart);
          }}
          className={cx(area, "min-h-40 text-[1rem]")}
        />
        {own.length || offered.length ? (
          <ul tabIndex={0} aria-label={t("fromBase")} className="max-h-64 space-y-0.5 overflow-y-auto rounded-[8px] border border-accent/50 bg-accent-soft/40 p-1.5">
            {own.map((l) => (
              <li key={l.drug}>
                <button type="button" onClick={() => takeOwn(l, true)} className="block min-h-10 w-full rounded-[8px] px-2 py-1 text-left hover:bg-surface">
                  <span className="break-words text-[0.9375rem] font-semibold">{rxDrugLabel(l)}</span> <span className="break-words text-[0.8125rem] text-text-2">{say(l)}</span>
                </button>
              </li>
            ))}
            {offered.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => {
                    const line = medicineQuickLine(m);
                    setChosen(line);
                    place(`${text.slice(0, from)}${line} ${text.slice(to)}`, from + line.length + 1);
                  }}
                  className="block min-h-10 w-full rounded-[8px] px-2 py-1 text-left hover:bg-surface"
                >
                  <span className="break-words text-[0.9375rem] font-semibold">{medicineLabel(m)}</span>
                  {m.inn ? <span className="text-[0.8125rem] text-text-2"> ({m.inn})</span> : null}
                </button>
              </li>
            ))}
          </ul>
        ) : often.length ? (
          <div className="space-y-1.5">
            <p className="flex items-center gap-1.5 text-[0.8125rem] font-medium text-text-2">
              <Star aria-hidden className="size-3.5" /> {te("often")}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {often.map((l) => (
                <button key={l.drug} type="button" title={say(l)} onClick={() => takeOwn(l, false)} className="inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-[8px] border border-border-strong bg-surface-2 px-3 text-[0.875rem] font-medium hover:border-accent hover:text-accent">
                  <span aria-hidden>+</span> <span className="truncate">{rxDrugLabel(l)}</span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {errorOf("schemeText")}
        {errorOf("plan")}
      </div>

      {lines.length ? (
        <section aria-labelledby={`${id}-seen`} className="space-y-2">
          <h2 id={`${id}-seen`} className="text-[0.875rem] font-medium text-text-2">
            {te("understood")}
          </h2>
          <ol className="divide-y divide-border rounded-[10px] border border-border bg-surface-2">
            {lines.map((l, i) => (
              <li key={i} className="flex items-start gap-2 px-3 py-2">
                {l.kind === "rx" ? <Pill aria-hidden className="mt-1 size-4 shrink-0 text-accent" /> : <span aria-hidden className="mt-1 grid size-4 shrink-0 place-items-center text-text-2">•</span>}
                <span className="min-w-0 flex-1 break-words text-[0.9375rem]">
                  {l.kind === "rx" ? (
                    <>
                      <span className="font-semibold">{rxDrugLabel(l.line)}</span> <span className="text-text-2">{say(l.line)}</span>
                    </>
                  ) : (
                    <>
                      <span className="text-text-2">{te("asAdvice")}</span> {l.text}
                    </>
                  )}
                </span>
                {unsure(l) ? (
                  <button type="button" onClick={() => turn(l.source, l.kind === "rx")} className={small}>
                    {te(l.kind === "rx" ? "isAdvice" : "isMedicine")}
                  </button>
                ) : null}
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      <details open={moreOpen || foldedError || undefined} className="group">
        <summary className="inline-flex min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-[8px] text-[0.875rem] font-medium text-text-2 hover:text-text [&::-webkit-details-marker]:hidden">
          <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />
          {te("more")}
        </summary>
        <div className="space-y-4 pt-3">
          <div className="space-y-1.5">
            <label htmlFor={`${id}-name`} className="block text-[0.875rem] font-medium">
              {tAll("templates.name")}
            </label>
            <input id={`${id}-name`} name="name" value={name} maxLength={120} autoComplete="off" aria-describedby={`${id}-name-hint`} onChange={(e) => setName(e.target.value || null)} className={cx(box, "h-11 text-[0.9375rem]")} />
            <p id={`${id}-name-hint`} className="text-[0.8125rem] text-text-2">
              {te("nameHint")}
            </p>
            {errorOf("name")}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {([["dxSecondary", dx2, setDx2], ["dxComplication", dx3, setDx3]] as const).map(([k, v, set]) => (
              <div key={k} className="space-y-1.5">
                <label htmlFor={`${id}-${k}`} className="block text-[0.875rem] font-medium">
                  {ts(k)}
                </label>
                <textarea id={`${id}-${k}`} name={k} rows={2} maxLength={2000} value={v} onChange={(e) => set(e.target.value)} className={cx(area, "text-[0.9375rem]")} />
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
