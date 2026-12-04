"use client";

import { PenLine, RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent } from "react";
import { flagOf, renderReport, type TemplateField } from "@/lib/diagnostic-template";
import { applyEchoCalculations, echoCalculations } from "@/lib/echo-calc";
import type { DiagnosticKindKey } from "@/lib/diagnostics";
import { buttonClass, cx } from "@/components/ui/primitives";

export interface ReportTemplate {
  id: string;
  name: string;
  study: DiagnosticKindKey;
  fields: TemplateField[];
  body: string;
  conclusion?: string;
}

type Values = Record<string, string>;

/**
 * A diagnostic report the way the doctor filled it in Word: the clinic's own
 * blank on a sheet of paper, its usual ("normal") wording already in place,
 * and every blank a spot inside the sentence. The doctor clicks a blank (or
 * presses Tab / Enter to go to the next one) and types; a number outside the
 * clinic's range turns red at once; echo values the program can compute fill
 * themselves. "Edit the whole text" turns the page into free text, exactly as
 * it will be printed, for anything the blank does not foresee.
 */
export function ReportEditor({ template }: { template: ReportTemplate }) {
  const t = useTranslations("reportEditor");
  const td = useTranslations("diagnostics");
  const computable = useMemo(() => new Set(echoCalculations(template.fields)), [template.fields]);
  const byKey = useMemo(() => new Map(template.fields.map((f) => [f.key, f])), [template.fields]);
  const normals = useMemo(() => Object.fromEntries(template.fields.filter((f) => f.normal).map((f) => [f.key, f.normal!])), [template.fields]);
  const [values, setValues] = useState<Values>(normals);
  const [auto, setAuto] = useState<Set<string>>(new Set());
  const [title, setTitle] = useState(template.name);
  // "Тавсия: …" alone: an empty first line is left for the conclusion itself, as on the Word blank.
  const [conclusion, setConclusion] = useState(template.conclusion ? (/^(тавсия|tavsiya)/i.test(template.conclusion) ? `\n${template.conclusion}` : template.conclusion) : "");
  const [freeText, setFreeText] = useState<string | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);

  const edit = (key: string, value: string) => {
    const keepAuto = new Set(auto);
    keepAuto.delete(key); // typed by the doctor: never overwritten again
    const next = { ...values, [key]: value };
    if (computable.size) {
      const r = applyEchoCalculations(template.fields, next, keepAuto);
      setValues(r.values);
      setAuto(r.auto);
    } else setValues(next);
  };

  const lines = useMemo(() => template.body.split(/\r?\n/), [template.body]);
  const abnormal = template.fields.filter((f) => flagOf(f, values[f.key]));
  const order = useMemo(() => [...template.body.matchAll(/\{\{\s*([a-zA-Z0-9]+)\s*\}\}/g)].map((m) => m[1]!), [template.body]);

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

  const startFree = () => setFreeText(renderReport(template.body, values).text);

  return (
    <div className="space-y-4">
      <input type="hidden" name="templateId" value={template.id} />
      <input type="hidden" name="kind" value={template.study} />
      {template.fields.map((f) => (
        <input key={f.key} type="hidden" name={`f_${f.key}`} value={values[f.key] ?? ""} />
      ))}
      {freeText !== null ? <input type="hidden" name="reportText" value={freeText} /> : null}

      <div className="rounded-[18px] border border-border bg-surface px-4 py-6 text-text shadow-card sm:px-10 sm:py-8">
        <label className="mb-4 block text-center">
          <span className="sr-only">{td("title")}</span>
          <input name="title" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={120} required className="w-full rounded-[8px] border border-transparent bg-transparent text-center text-[1.1875rem] font-bold uppercase tracking-[0.03em] hover:border-border focus:border-accent focus:outline-none" />
        </label>

        {freeText === null ? (
          <div ref={pageRef} className="space-y-1.5 font-[Georgia,'Times_New_Roman',serif] text-[1rem] leading-[1.9]">
            {lines.map((line, i) => (
              <p key={i} className="min-h-[1em]">
                {splitLine(line).map((part, j) =>
                  part.key ? (
                    <Blank
                      key={`${part.key}-${j}`}
                      field={byKey.get(part.key)!}
                      value={values[part.key] ?? ""}
                      computed={auto.has(part.key)}
                      onChange={(v) => edit(part.key!, v)}
                      onNext={(back) => focusNext(part.key!, back)}
                      isLast={order[order.length - 1] === part.key}
                      flagLabel={(f) => td(f === "HIGH" ? "high" : "low")}
                      rangeLabel={(min, max) => td("normalRange", { min: dec(min), max: dec(max) })}
                    />
                  ) : (
                    <span key={j}>{part.text}</span>
                  ),
                )}
              </p>
            ))}
          </div>
        ) : (
          <label className="block">
            <span className="mb-1 block text-[0.8125rem] font-medium text-text-2">{t("freeTextLabel")}</span>
            <textarea value={freeText} onChange={(e) => setFreeText(e.target.value)} rows={Math.min(40, freeText.split("\n").length + 2)} maxLength={20_000} className="block w-full rounded-[10px] border border-border-strong bg-surface px-3 py-2 font-[Georgia,'Times_New_Roman',serif] text-[1rem] leading-[1.8] focus:border-accent focus:outline-none focus:ring-4 focus:ring-[var(--focus)]" />
          </label>
        )}

        <label className="mt-5 block">
          <span className="mb-1 block text-[1rem] font-bold">{td("conclusion")}</span>
          <textarea
            id="report-conclusion"
            name="conclusion"
            value={conclusion}
            onChange={(e) => setConclusion(e.target.value)}
            rows={Math.max(3, conclusion.split("\n").length + 1)}
            maxLength={10_000}
            required
            className="block w-full rounded-[10px] border border-border-strong bg-surface px-3 py-2 font-[Georgia,'Times_New_Roman',serif] text-[1rem] leading-[1.7] focus:border-accent focus:outline-none focus:ring-4 focus:ring-[var(--focus)]"
          />
          <span className="mt-1 block text-[0.78125rem] text-text-3">{t("conclusionHint")}</span>
        </label>
      </div>

      {abnormal.length ? (
        <p className="rounded-[10px] bg-danger-soft px-3 py-2 text-[0.875rem] font-medium text-danger" role="status">
          {td("abnormalList", { list: abnormal.map((f) => `${f.label} ${values[f.key]}`).join(", ") })}
        </p>
      ) : null}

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
    </div>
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

/** One blank inside the sentence: wraps with the text like a word in Word. */
function Blank({
  field,
  value,
  computed,
  onChange,
  onNext,
  isLast,
  flagLabel,
  rangeLabel,
}: {
  field: TemplateField;
  value: string;
  computed: boolean;
  onChange: (v: string) => void;
  onNext: (back: boolean) => void;
  isLast: boolean;
  flagLabel: (f: "HIGH" | "LOW") => string;
  rangeLabel: (min: number, max: number) => string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const flag = flagOf(field, value);
  // Values set from outside (normal text, computed echo values) show up unless the doctor is typing here.
  useEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el && (el.textContent ?? "") !== value) el.textContent = value;
  }, [value]);
  const range = field.min !== undefined && field.max !== undefined ? rangeLabel(field.min, field.max) : "";
  const label = [field.label, field.unit, range, flag ? flagLabel(flag) : ""].filter(Boolean).join(" · ");
  const onKeyDown = (e: KeyboardEvent<HTMLSpanElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      onNext(e.shiftKey);
    }
  };
  const onPaste = (e: ClipboardEvent<HTMLSpanElement>) => {
    e.preventDefault();
    const text = e.clipboardData.getData("text/plain").replace(/\s+/g, " ");
    document.execCommand("insertText", false, text);
  };
  return (
    <span
      ref={ref}
      role="textbox"
      tabIndex={0}
      contentEditable
      suppressContentEditableWarning
      data-blank={field.key}
      data-placeholder={field.unit ? "…" : "……"}
      aria-label={label}
      aria-invalid={flag ? true : undefined}
      title={label}
      enterKeyHint={isLast ? "done" : "next"}
      inputMode={field.min !== undefined ? "decimal" : "text"}
      onInput={(e) => onChange((e.currentTarget.textContent ?? "").replace(/ /g, " "))}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
      onFocus={(e) => {
        if (field.min !== undefined) selectAll(e.currentTarget);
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
  );
}
