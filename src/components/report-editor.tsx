"use client";

import { ChevronDown, Eye, EyeOff, MessageSquarePlus, PenLine, RotateCcw, Sparkles, Table2, TriangleAlert } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { ageCellMatches, fieldsForAge, flagOf, parseRefTables, renderReport, withNorms, type TemplateField } from "@/lib/diagnostic-template";
import { applyEchoCalculations, echoCalculations } from "@/lib/echo-calc";
import { criticalFindings, draftConclusion } from "@/lib/critical-findings";
import type { DiagnosticKindKey } from "@/lib/diagnostics";
import { applyOrgans, organGroups, skippedOrgans } from "@/lib/report-organs";
import type { LearnedLine } from "@/lib/line-suggest";
import { matchesSearch } from "@/lib/search-text";
import { useLineSuggest } from "@/components/line-suggest";
import { inScript, paperLocale } from "@/lib/uz-script";
import { SEGMENTS_KEY, WALL_MOTION_KEY, parseSegments, wallMotionText } from "@/lib/wall-motion";
import { WallMotionEditor } from "@/components/wall-motion";
import { Alert, buttonClass, cx } from "@/components/ui/primitives";

export interface ReportTemplate {
  id: string;
  name: string;
  study: DiagnosticKindKey;
  fields: TemplateField[];
  body: string;
  conclusion?: string;
  refs?: string;
}

type Values = Record<string, string>;

/**
 * A diagnostic report the way the doctor filled it in Word: the clinic's own
 * blank on a sheet of paper, its usual ("normal") wording already in place,
 * and every blank a spot inside the sentence. The doctor clicks a blank (or
 * presses Tab / Enter to go to the next one) and types; a blank with choices
 * opens its list (as Word's drop-down did); a number outside the clinic's range
 * turns red at once - for a child against the clinic's norm for that age; echo
 * and prostate values the program can compute fill themselves; an echo blank
 * with the 17-segment map writes the wall-motion finding from the clicked
 * segments. "Edit the whole text" turns the page into free text, exactly as it
 * will be printed, for anything the blank does not foresee.
 */
export function ReportEditor({ template, ageYears = null, sex = null, prefill, learned, autoConclusion = false }: { template: ReportTemplate; ageYears?: number | null; sex?: string | null; prefill?: Values; learned?: { options: Record<string, string[]>; conclusions: LearnedLine[] }; /** The doctor's choice: the conclusion writes itself from the blank until they type in it. */ autoConclusion?: boolean }) {
  const t = useTranslations("reportEditor");
  const td = useTranslations("diagnostics");
  const tw = useTranslations("wallMotion");
  const locale = useLocale();
  const fields = useMemo(() => fieldsForAge(template.fields, ageYears, sex), [template.fields, ageYears, sex]);
  /** Fields whose norm here is the clinic's norm for this age (not the adult one). */
  const ageNormKeys = useMemo(
    () => new Set(ageYears === null ? [] : template.fields.filter((f) => f.ages?.some((a) => !a.skip && ageYears >= a.from && ageYears <= a.to) && !(f.sex && sex && f.sex !== sex)).map((f) => f.key)),
    [template.fields, ageYears, sex],
  );
  const body = useMemo(() => withNorms(template.body, fields), [template.body, fields]);
  const computable = useMemo(() => new Set(echoCalculations(fields)), [fields]);
  const byKey = useMemo(() => new Map(fields.map((f) => [f.key, f])), [fields]);
  const hasSegments = byKey.has(SEGMENTS_KEY);
  const hasWallText = byKey.has(WALL_MOTION_KEY);
  const tables = useMemo(() => parseRefTables(template.refs), [template.refs]);

  const [state, setState] = useState<{ values: Values; auto: Set<string> }>(() => {
    const start: Values = Object.fromEntries(fields.filter((f) => f.normal).map((f) => [f.key, f.normal!]));
    // Measured today at the front desk / by the nurse (pulse, body surface area): filled, the doctor may change it.
    for (const [k, v] of Object.entries(prefill ?? {})) if (byKey.has(k) && v && !start[k]) start[k] = v;
    return computable.size ? applyEchoCalculations(fields, start, new Set()) : { values: start, auto: new Set() };
  });
  const { values, auto } = state;
  const [title, setTitle] = useState(template.name);
  // "Тавсия: …" alone: an empty first line is left for the conclusion itself, as on the Word blank.
  const [conclusion, setConclusion] = useState(template.conclusion ? (/^(тавсия|tavsiya)/i.test(template.conclusion) ? `\n${template.conclusion}` : template.conclusion) : "");
  const [freeText, setFreeText] = useState<string | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  // Organ by organ: what is left as the blank opened it stays off the paper, a remark goes under its organ.
  const groups = useMemo(() => organGroups(body), [body]);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [choice, setChoice] = useState<Record<number, boolean>>({});
  const skipped = useMemo(() => skippedOrgans(body, fields, values, notes, choice), [body, fields, values, notes, choice]);
  const conclusionRef = useRef<HTMLTextAreaElement>(null);
  // Until the doctor types in the conclusion, it follows the blank (the doctor's "auto conclusion" choice).
  const [typed, setTyped] = useState(false);
  const typeConclusion = (v: string) => {
    setTyped(true);
    setConclusion(v);
  };
  const suggest = useLineSuggest({ el: conclusionRef, pool: learned?.conclusions, label: td("conclusion"), min: 2, onText: typeConclusion });

  /** New values, with computed fields refreshed; `keepAuto` are the keys still filled by the program. */
  const commit = (next: Values, keepAuto: Set<string>) => {
    const wallAuto = keepAuto.has(WALL_MOTION_KEY);
    const r = computable.size ? applyEchoCalculations(fields, next, keepAuto) : { values: next, auto: new Set(keepAuto) };
    if (wallAuto) r.auto.add(WALL_MOTION_KEY);
    setState(r);
  };

  const edit = (key: string, value: string) => {
    const keepAuto = new Set(auto);
    keepAuto.delete(key); // typed by the doctor: never overwritten again
    commit({ ...values, [key]: value }, keepAuto);
  };

  /** The segments clicked on the map; their finding goes into the wall-motion blank unless the doctor wrote it. */
  const editSegments = (value: string) => {
    const next: Values = { ...values, [SEGMENTS_KEY]: value };
    const keepAuto = new Set(auto);
    if (hasWallText && (keepAuto.has(WALL_MOTION_KEY) || !(values[WALL_MOTION_KEY] ?? "").trim())) {
      const pl = paperLocale(locale, template.body);
      const text = wallMotionText(
        parseSegments(value),
        (seg) => inScript(pl, tw(`seg.${seg}` as never)),
        (score) => inScript(pl, tw(`score.${score}` as never)),
      );
      next[WALL_MOTION_KEY] = text;
      if (text) keepAuto.add(WALL_MOTION_KEY);
      else keepAuto.delete(WALL_MOTION_KEY);
    }
    commit(next, keepAuto);
  };

  const lines = useMemo(() => body.split(/\r?\n/), [body]);
  const abnormal = fields.filter((f) => flagOf(f, values[f.key]));
  const critical = useMemo(() => criticalFindings(template.study, fields, values, ageYears), [template.study, fields, values, ageYears]);

  /** The draft conclusion from the filled blank, in the paper's script; the doctor edits it and confirms. */
  const draft = useMemo(() => {
    const pl = paperLocale(locale, template.body);
    return draftConclusion(template.study, fields, values, {
      line: (label, value, flag, min, max) => inScript(pl, td("draftLine", { label, value, flag: td(flag === "HIGH" ? "high" : "low"), min: dec(min), max: dec(max) })),
      allNormal: inScript(pl, td("draftAllNormal")),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dec and td are stable for the page
  }, [locale, template.body, template.study, fields, values]);
  const shipped = (template.conclusion ?? "").trim();
  // Auto: the draft and the blank's own lines ("Тавсия: …"), refreshed with every value until the doctor types here.
  const shownConclusion = autoConclusion && !typed && (!conclusion.trim() || conclusion.trim() === shipped) ? `${draft}\n${shipped}`.trim() : conclusion;
  const writeDraft = () => {
    const current = shownConclusion.trim();
    // Empty or still the blank's own text: the draft goes first; otherwise below what the doctor wrote.
    typeConclusion(!current || current === shipped ? `${draft}\n${shipped}`.trim() : current.includes(draft) ? current : `${current}\n${draft}`);
    document.getElementById("report-conclusion")?.focus();
  };
  const order = useMemo(() => [...body.matchAll(/\{\{\s*([a-zA-Z0-9]+)\s*\}\}/g)].map((m) => m[1]!), [body]);

  /** Enter (or Tab) in a blank: the next blank. */
  const focusNext = (key: string, back = false) => {
    const blanks = [...(pageRef.current?.querySelectorAll<HTMLElement>("[data-blank]") ?? [])];
    const i = blanks.findIndex((b) => b.dataset.blank === key);
    const next = blanks[back ? i - 1 : i + 1];
    if (next) {
      next.focus();
      selectAll(next);
    } else if (!back) document.getElementById("report-conclusion")?.focus();
  };

  const startFree = () => setFreeText(renderReport(applyOrgans(body, skipped, notes), values).text);
  const childTables = ageYears !== null && ageYears < 18 && tables.some((tb) => ageColumn(tb.head) >= 0 && tb.rows.some((r) => ageCellMatches(r[ageColumn(tb.head)] ?? "", ageYears)));

  return (
    <div className="space-y-4">
      <input type="hidden" name="templateId" value={template.id} />
      <input type="hidden" name="kind" value={template.study} />
      <input type="hidden" name="$confirm" value="1" />
      {fields.map((f) => (
        <input key={f.key} type="hidden" name={`f_${f.key}`} value={values[f.key] ?? ""} />
      ))}
      <input type="hidden" name="organSkip" value={[...skipped].join(",")} />
      {Object.entries(notes).map(([i, v]) => (v.trim() ? <input key={i} type="hidden" name={`note_${i}`} value={v} /> : null))}
      {freeText !== null ? <input type="hidden" name="reportText" value={freeText} /> : null}

      {critical.length ? (
        <Alert tone="danger" title={<span className="inline-flex items-center gap-1.5"><TriangleAlert aria-hidden className="size-4" /> {t("criticalTitle")}</span>}>
          <ul className="list-disc space-y-0.5 pl-5">
            {critical.map((c) => (
              <li key={c.code}>{t(`critical.${c.code}`, { value: c.value })}</li>
            ))}
          </ul>
          <p className="mt-1 text-[0.8125rem]">{t("criticalHint")}</p>
        </Alert>
      ) : null}

      <div className="rounded-[18px] border border-border bg-surface px-4 py-6 text-text shadow-card sm:px-10 sm:py-8">
        <label className="mb-4 block text-center">
          <span className="sr-only">{td("title")}</span>
          <input name="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required className="w-full rounded-[8px] border border-transparent bg-transparent text-center text-[1.1875rem] font-bold uppercase tracking-[0.03em] hover:border-border focus:border-accent focus:outline-none" />
        </label>

        {freeText === null ? (
          <div ref={pageRef} className="space-y-1.5 font-[Georgia,'Times_New_Roman',serif] text-[1rem] leading-[1.9]">
            {groups.length ? <p className="font-sans text-[0.8125rem] leading-snug text-text-2">{t("organsHint")}</p> : null}
            {lines.map((line, i) => {
              const gi = groups.findIndex((g) => i >= g.start && i < g.end);
              const g = groups[gi];
              const off = gi >= 0 && skipped.has(gi);
              return (
              <div key={i} className={cx(off && "border-l-2 border-dashed border-border-strong pl-2 text-text-2")}>
              {g && i === g.start ? (
                <span className="float-right ml-2 flex items-center gap-1 font-sans leading-normal">
                  {notes[gi] === undefined ? (
                    <button type="button" onClick={() => setNotes((n) => ({ ...n, [gi]: "" }))} title={t("organNote", { organ: g.label })} aria-label={t("organNote", { organ: g.label })} className="grid size-8 place-items-center rounded-full text-text-3 hover:bg-accent-soft hover:text-accent">
                      <MessageSquarePlus aria-hidden className="size-4" />
                    </button>
                  ) : null}
                  <button type="button" aria-pressed={!off} onClick={() => setChoice((c) => ({ ...c, [gi]: off }))} aria-label={t(off ? "organOffLabel" : "organOnLabel", { organ: g.label })} className={cx("inline-flex min-h-8 items-center gap-1 rounded-full px-2 text-[0.75rem] font-medium", off ? "bg-surface-2 text-text-2" : "text-text-3 hover:bg-accent-soft hover:text-accent")}>
                    {off ? <EyeOff aria-hidden className="size-3.5" /> : <Eye aria-hidden className="size-3.5" />}
                    {off ? t("organOff") : null}
                  </button>
                </span>
              ) : null}
              <p className="min-h-[1em]">
                {splitLine(line).map((part, j) =>
                  part.key ? (
                    <Blank
                      key={`${part.key}-${j}`}
                      field={byKey.get(part.key)!}
                      own={learned?.options[part.key]}
                      value={values[part.key] ?? ""}
                      computed={auto.has(part.key)}
                      onChange={(v) => edit(part.key!, v)}
                      onNext={(back) => focusNext(part.key!, back)}
                      isLast={order[order.length - 1] === part.key}
                      flagLabel={(f) => td(f === "HIGH" ? "high" : "low")}
                      rangeLabel={(min, max) => td("normalRange", { min: dec(min), max: dec(max) }) + (ageNormKeys.has(part.key!) && ageYears !== null ? ` · ${t("ageNorm", { age: ageYears })}` : "")}
                      choicesLabel={t("choices")}
                    />
                  ) : (
                    <span key={j}>{part.text}</span>
                  ),
                )}
              </p>
              {g && i === g.end - 1 && notes[gi] !== undefined ? (
                <textarea
                  autoFocus
                  rows={Math.max(1, Math.ceil((notes[gi] ?? "").length / 70))}
                  maxLength={1000}
                  value={notes[gi]}
                  onChange={(e) => setNotes((n) => ({ ...n, [gi]: e.target.value }))}
                  aria-label={t("organNote", { organ: g.label })}
                  placeholder={t("organNotePlaceholder", { organ: g.label })}
                  className="my-1 block w-full rounded-[8px] border border-border-strong bg-surface px-2.5 py-1.5 font-sans text-[0.9375rem] leading-normal focus:border-accent focus:outline-none focus:ring-4 focus:ring-[var(--focus)]"
                />
              ) : null}
              </div>
              );
            })}
          </div>
        ) : (
          <label className="block">
            <span className="mb-1 block text-[0.8125rem] font-medium text-text-2">{t("freeTextLabel")}</span>
            <textarea value={freeText} onChange={(e) => setFreeText(e.target.value)} rows={Math.min(40, freeText.split("\n").length + 2)} maxLength={20_000} className="block w-full rounded-[10px] border border-border-strong bg-surface px-3 py-2 font-[Georgia,'Times_New_Roman',serif] text-[1rem] leading-[1.8] focus:border-accent focus:outline-none focus:ring-4 focus:ring-[var(--focus)]" />
          </label>
        )}

        {hasSegments ? <WallMotionEditor value={values[SEGMENTS_KEY] ?? ""} onChange={editSegments} /> : null}

        <div className="mt-5">
          <label htmlFor="report-conclusion" className="mb-1 block text-[1rem] font-bold">{td("conclusion")}</label>
          <span className="relative block">
          <textarea
            ref={conclusionRef}
            id="report-conclusion"
            name="conclusion"
            value={shownConclusion}
            onChange={(e) => {
              typeConclusion(e.target.value);
              suggest.onTyped();
            }}
            onKeyDown={suggest.onKeyDown}
            onBlur={suggest.onBlur}
            {...suggest.aria}
            rows={Math.max(3, shownConclusion.split("\n").length + 1)}
            maxLength={10_000}
            required
            className="block w-full rounded-[10px] border border-border-strong bg-surface px-3 py-2 font-[Georgia,'Times_New_Roman',serif] text-[1rem] leading-[1.7] focus:border-accent focus:outline-none focus:ring-4 focus:ring-[var(--focus)]"
          />
          {suggest.list}
          </span>
          <span className="mt-1 block text-[0.78125rem] text-text-3">{t("conclusionHint")}</span>
        </div>
        <button type="button" onClick={writeDraft} className={buttonClass("secondary", "sm", "mt-2")}>
          <Sparkles aria-hidden className="size-4" /> {td("draftConclusion")}
        </button>
      </div>

      {abnormal.length ? (
        <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[0.875rem] font-medium text-danger" role="status">
          {td("abnormalList", { list: abnormal.map((f) => `${f.label} ${values[f.key]}`).join(", ") })}
        </p>
      ) : null}
      {ageNormKeys.size && ageYears !== null ? <p className="text-[0.8125rem] text-text-2">{t("ageNormsUsed", { age: ageYears })}</p> : null}

      {/* Nothing the program filled in is final until the doctor has read it: the blank's usual wording,
          computed values and a draft conclusion are confirmed here before the report is saved. */}
      <label className="flex items-start gap-2.5 rounded-[12px] border border-border bg-surface-2 px-3 py-2.5 text-[0.875rem]">
        <input type="checkbox" name="reviewed" value="on" required className="mt-0.5 size-[1.125rem] shrink-0 accent-[var(--accent)]" />
        <span>
          <span className="font-medium">{t("reviewed")}</span>
          {auto.size ? <span className="block text-[0.8125rem] text-text-2">{t("reviewedComputed", { count: auto.size })}</span> : null}
        </span>
      </label>

      <div className="flex flex-wrap items-center gap-2">
        {freeText === null ? (
          <button type="button" onClick={startFree} className={buttonClass("ghost", "sm")}>
            <PenLine aria-hidden className="size-4" /> {t("freeText")}
          </button>
        ) : (
          <button type="button" onClick={() => setFreeText(null)} className={buttonClass("ghost", "sm")}>
            <RotateCcw aria-hidden className="size-4" /> {t("backToBlank")}
          </button>
        )}
        <span className="text-[0.78125rem] text-text-3">{freeText === null ? t("keysHint") : t("freeTextHint")}</span>
      </div>

      {tables.length ? <RefTables tables={tables} ageYears={ageYears} open={childTables} /> : null}
    </div>
  );
}

/** Index of the age column of a reference table ("Возраст", "Ёши", "Yoshi", "Age"), or -1. */
function ageColumn(head: string[]): number {
  return head.findIndex((h) => /возраст|ёш|yosh|age/i.test(h));
}

/** The clinic's reference tables under the blank; the row for the patient's age stands out. */
function RefTables({ tables, ageYears, open }: { tables: ReturnType<typeof parseRefTables>; ageYears: number | null; open: boolean }) {
  const t = useTranslations("reportEditor");
  return (
    <details className="rounded-[14px] border border-border bg-surface px-4 py-3 shadow-card" open={open}>
      <summary className="flex cursor-pointer items-center gap-2 text-[0.9375rem] font-semibold">
        <Table2 aria-hidden className="size-4 text-accent" /> {t("refsTitle", { count: tables.length })}
      </summary>
      {ageYears !== null ? <p className="mt-2 text-[0.8125rem] text-text-2">{t("refsAgeRow", { age: ageYears })}</p> : null}
      <div className="mt-3 space-y-4">
        {tables.map((tb, i) => {
          const ac = ageColumn(tb.head);
          return (
            <section key={i} className="min-w-0">
              {tb.title ? <h3 className="mb-1.5 text-[0.875rem] font-semibold">{tb.title}</h3> : null}
              <div className="overflow-x-auto rounded-[8px] border border-border" tabIndex={0} role="region" aria-label={t("refsTableLabel", { title: tb.title || String(i + 1) })}>
                <table className="w-full border-collapse text-[0.8125rem]">
                  <thead className="bg-sunken">
                    <tr>
                      {tb.head.map((h, j) => (
                        <th key={j} scope="col" className="border-b border-border px-2 py-1.5 text-left font-semibold">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tb.rows.map((r, k) => {
                      const mine = ac >= 0 && ageYears !== null && ageCellMatches(r[ac] ?? "", ageYears);
                      return (
                        <tr key={k} className={mine ? "bg-accent-soft font-semibold" : "odd:bg-surface even:bg-surface-2"} aria-current={mine ? "true" : undefined}>
                          {tb.head.map((_, j) => (
                            <td key={j} className="border-b border-border px-2 py-1 align-top">{r[j] ?? ""}</td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })}
      </div>
    </details>
  );
}

/** Comma decimals, as the clinic writes them. */
const dec = (n: number) => String(n).replace(".", ",");

function splitLine(line: string): { text: string; key?: string }[] {
  const out: { text: string; key?: string }[] = [];
  let last = 0;
  for (const m of line.matchAll(/\{\{\s*([a-zA-Z0-9]+)\s*\}\}/g)) {
    if (m.index! > last) out.push({ text: line.slice(last, m.index) });
    out.push({ text: "", key: m[1]! });
    last = m.index! + m[0].length;
  }
  if (last < line.length) out.push({ text: line.slice(last) });
  return out;
}

function selectAll(el: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

/** One blank inside the sentence: wraps with the text like a word in Word; a blank with choices opens its list. */
function Blank({
  field,
  own = [],
  value,
  computed,
  onChange,
  onNext,
  isLast,
  flagLabel,
  rangeLabel,
  choicesLabel,
}: {
  field: TemplateField;
  /** What the doctor wrote here on earlier reports. */
  own?: string[];
  value: string;
  computed: boolean;
  onChange: (v: string) => void;
  onNext: (back: boolean) => void;
  isLast: boolean;
  flagLabel: (f: "HIGH" | "LOW") => string;
  rangeLabel: (min: number, max: number) => string;
  choicesLabel: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const listId = useId();
  const choices = useMemo(() => (own.length ? [...new Set([...(field.options?.length ? field.options : field.normal ? [field.normal] : []), ...own])] : (field.options ?? [])), [field.options, field.normal, own]);
  // While a word is being typed the list narrows to what matches; a whole choice (or nothing alike) shows them all.
  const alike = own.length && value.trim() && !choices.includes(value) ? choices.filter((o) => matchesSearch(o, value)) : [];
  const options = alike.length ? alike : choices;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const flag = flagOf(field, value);
  // Values set from outside (normal text, computed echo values) show up unless the doctor is typing here.
  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el && (el.textContent ?? "") !== value) el.textContent = value;
  }, [value]);
  const range = field.min !== undefined && field.max !== undefined ? rangeLabel(field.min, field.max) : "";
  const label = [field.label, field.unit, range, flag ? flagLabel(flag) : ""].filter(Boolean).join(" · ");
  const pick = (option: string) => {
    if (ref.current) ref.current.textContent = option;
    onChange(option);
    setOpen(false);
    setActive(-1);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (options.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      setOpen(true);
      setActive((i) => (e.key === "ArrowDown" ? (i + 1) % options.length : (i <= 0 ? options.length : i) - 1));
      return;
    }
    if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
      setActive(-1);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (open && active >= 0 && options[active] !== undefined) pick(options[active]!);
      onNext(e.shiftKey);
    }
  };
  const onPaste = (e: ClipboardEvent<HTMLSpanElement>) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain").replace(/\s+/g, " ");
    document.execCommand("insertText", false, text);
  };
  return (
    <span className="relative">
      <span
        ref={ref}
        role={options.length ? "combobox" : "textbox"}
        tabIndex={0}
        contentEditable
        suppressContentEditableWarning
        data-blank={field.key}
        data-placeholder={field.unit ? "…" : "……"}
        aria-label={label}
        aria-invalid={flag ? true : undefined}
        {...(options.length ? { "aria-haspopup": "listbox" as const, "aria-expanded": open, "aria-controls": listId, "aria-autocomplete": "list" as const, ...(open && active >= 0 ? { "aria-activedescendant": `${listId}-${active}` } : {}) } : {})}
        title={label}
        enterKeyHint={isLast ? "done" : "next"}
        inputMode={field.min !== undefined ? "decimal" : "text"}
        onInput={(e) => onChange((e.currentTarget.textContent ?? "").replace(/ /g, " "))}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onFocus={(e) => {
          if (field.min !== undefined) selectAll(e.currentTarget);
          if (options.length) setOpen(true);
        }}
        onBlur={() => {
          setOpen(false);
          setActive(-1);
        }}
        className={cx(
          "inline min-w-[2.5ch] rounded-[4px] border-b-2 px-1 py-0.5 font-sans text-[0.96875rem] font-semibold outline-none transition-colors [box-decoration-break:clone] [-webkit-box-decoration-break:clone] empty:before:content-[attr(data-placeholder)] focus:bg-accent-soft focus:ring-2 focus:ring-[var(--focus)]",
          // An empty blank is the place to type: it stands out (accent) in light and dark alike.
          flag
            ? "border-danger bg-danger-soft text-danger"
            : computed
              ? "border-dotted border-accent bg-accent-soft/50 text-accent"
              : "border-dotted border-text-3 bg-surface-2 text-text empty:border-solid empty:border-accent empty:bg-accent-soft empty:px-2.5 empty:before:font-bold empty:before:text-accent",
        )}
      />
      {options.length ? <ChevronDown aria-hidden className="ml-0.5 inline size-3.5 align-middle text-text-3" /> : null}
      {options.length && open ? (
        <span id={listId} role="listbox" aria-label={`${choicesLabel}: ${field.label}`} className="absolute left-0 top-full z-30 mt-1 block w-max min-w-[12rem] max-w-[min(26rem,80vw)] rounded-[10px] border border-border bg-surface py-1 font-sans text-[0.875rem] leading-snug shadow-card">
          {options.map((o, i) => (
            <span
              key={o}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={o === value}
              onMouseDown={(e) => {
                e.preventDefault(); // keep the caret in the blank
                pick(o);
              }}
              onMouseEnter={() => setActive(i)}
              className={cx("block cursor-pointer whitespace-normal px-3 py-1.5", i === active ? "bg-accent-soft text-accent" : "", o === value ? "font-semibold" : "font-normal")}
            >
              {o}
            </span>
          ))}
        </span>
      ) : null}
    </span>
  );
}
