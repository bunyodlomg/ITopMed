"use client";

import { ArrowDown, ArrowUp, ListPlus, Plus, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { useQuickToLine } from "@/components/rx-quick-write";
import { useFormResult } from "@/components/ui/form";
import { buttonClass, cx } from "@/components/ui/primitives";
import { useMedicineBase } from "@/components/use-medicine-base";
import { findMedicines, medicineLabel, medicineQuickLine } from "@/lib/medicines";
import { parseQuickLines, quickNameTyped } from "@/lib/rx-quick";
import { parseTimes } from "@/lib/rx-schedule";
import { schemeLines, type RxSchemeItem } from "@/lib/rx-scheme";

type Row = Required<RxSchemeItem> & { key: number };
const FIELDS = ["drug", "inn", "dose", "frequency", "times", "durationDays", "instructions", "route"] as const;

const input = "h-10 w-full min-w-0 rounded-[8px] border border-border-strong bg-surface px-3 text-[0.9375rem] text-text focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]";

/**
 * The medicines of a treatment template: a numbered list, each line corrected in place, moved or taken
 * off; a new one is written the way the doctor writes it on paper, the clinic's base offering names.
 * A whole treatment can also be written or pasted at once: its medicines become lines, the rest advice.
 * The form gets them as the template's text lines (see src/lib/rx-scheme.ts).
 */
export function TreatmentTemplateEditor({ slug, initial, initialPlan, tabletWord }: { slug: string; initial: RxSchemeItem[]; initialPlan: string; tabletWord: string }) {
  const t = useTranslations("clinic.rx");
  const te = useTranslations("templates.editor");
  const tErr = useTranslations();
  const [plan, setPlan] = useState(initialPlan);
  const [bulk, setBulk] = useState("");
  const [placed, setPlaced] = useState<{ meds: number; advice: number } | null>(null);
  const id = useId();
  const next = useRef(initial.length);
  const [rows, setRows] = useState<Row[]>(() => initial.map((it, i) => ({ ...(Object.fromEntries(FIELDS.map((k) => [k, it[k] ?? ""])) as Required<RxSchemeItem>), key: i })));
  const [text, setText] = useState("");
  const [chosen, setChosen] = useState("");
  const [unread, setUnread] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const { items: base, load } = useMedicineBase(slug);
  const toLine = useQuickToLine(tabletWord);
  const result = useFormResult();
  const error = result.fieldErrors?.schemeText;

  const name = text.trim() === chosen ? null : quickNameTyped(text);
  const offered = name && base ? findMedicines(base, name, 12, !name.includes(" ")) : [];

  const change = (key: number, patch: Partial<Row>) => setRows((old) => old.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const move = (i: number, by: number) =>
    setRows((old) => {
      const out = [...old];
      const [r] = out.splice(i, 1);
      out.splice(i + by, 0, r!);
      return out;
    });
  const append = (meds: ReturnType<typeof toLine>[]) => {
    const fresh = meds.map((m) => ({ ...(Object.fromEntries(FIELDS.map((k) => [k, m[k]])) as Required<RxSchemeItem>), key: next.current++ }));
    setRows((old) => [...old, ...fresh]);
  };
  const placeAll = () => {
    const lines = parseQuickLines(bulk);
    const meds = lines.flatMap((p) => (p.kind === "rx" ? [toLine(p.rx)] : []));
    const advice = lines.flatMap((p) => (p.kind === "advice" ? [p.text] : []));
    if (!lines.length) return;
    append(meds);
    if (advice.length) setPlan((old) => [old.trimEnd(), ...advice].filter(Boolean).join("\n"));
    setPlaced({ meds: meds.length, advice: advice.length });
    setBulk("");
  };
  const add = () => {
    const meds = parseQuickLines(text).flatMap((p) => (p.kind === "rx" ? [toLine(p.rx)] : []));
    setUnread(!meds.length && Boolean(text.trim()));
    if (!meds.length) return;
    append(meds);
    setText("");
    setChosen("");
    box.current?.focus();
  };
  // The text format keeps a cell on one line, between bars.
  const cell = (v: string) => v.replace(/\s*[|\r\n]+\s*/g, ", ").trim();
  const value = schemeLines({ items: rows.map((r) => Object.fromEntries(FIELDS.map((k) => [k, cell(r[k])])) as Required<RxSchemeItem>) });

  const field = (r: Row, k: (typeof FIELDS)[number], label: string, className: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}, onText?: (v: string) => void) => (
    <div className={cx("space-y-1", className)}>
      <label htmlFor={`${id}-${r.key}-${k}`} className="block text-[0.8125rem] text-text-2">
        {label}
      </label>
      <input id={`${id}-${r.key}-${k}`} value={r[k]} onChange={(e) => (onText ? onText(e.target.value) : change(r.key, { [k]: e.target.value }))} className={input} {...extra} />
    </div>
  );
  const icon = "grid size-9 place-items-center rounded-[8px] text-text-3 hover:bg-chip hover:text-text disabled:opacity-30";

  return (
    <fieldset className="space-y-3">
      <legend className="text-[0.9375rem] font-semibold">{te("meds")}</legend>
      <input type="hidden" name="schemeText" value={value} />
      <div className="space-y-2 rounded-[10px] border border-border-strong p-3">
        <label htmlFor={`${id}-bulk`} className="block text-[0.875rem] font-medium">
          {te("bulk")}
        </label>
        <p id={`${id}-bulk-hint`} className="text-[0.8125rem] text-text-2">
          {te("bulkHint")}
        </p>
        <textarea id={`${id}-bulk`} aria-describedby={`${id}-bulk-hint`} rows={4} value={bulk} spellCheck={false} placeholder={te("addPlaceholder")} onChange={(e) => setBulk(e.target.value)} className={cx(input, "h-auto min-h-24 resize-y py-2 leading-relaxed")} />
        <button type="button" onClick={placeAll} disabled={!bulk.trim()} className={buttonClass("secondary", "md")}>
          <ListPlus aria-hidden className="size-4" /> {te("bulkButton")}
        </button>
        <p role="status" className="text-[0.8125rem] text-success empty:hidden">{placed ? te("bulkDone", placed) : ""}</p>
      </div>
      {rows.length ? (
        <ol className="space-y-2.5">
          {rows.map((r, i) => (
            <li key={r.key} className="rounded-[10px] border border-border-strong bg-surface-2 p-3">
              <div className="flex items-end gap-1.5">
                <span aria-hidden className="grid h-10 w-7 shrink-0 place-items-center font-semibold tabular-nums">
                  {i + 1}.
                </span>
                {/* Another name is another medicine: the old international name must not stay with it. */}
                {field(r, "drug", te("drug"), "min-w-0 flex-1", { required: true, maxLength: 200 }, (v) => change(r.key, { drug: v, inn: "" }))}
                <button type="button" disabled={i === 0} onClick={() => move(i, -1)} aria-label={te("up", { name: r.drug })} className={cx(icon, "max-sm:hidden")}>
                  <ArrowUp aria-hidden className="size-4" />
                </button>
                <button type="button" disabled={i === rows.length - 1} onClick={() => move(i, 1)} aria-label={te("down", { name: r.drug })} className={cx(icon, "max-sm:hidden")}>
                  <ArrowDown aria-hidden className="size-4" />
                </button>
                <button type="button" onClick={() => setRows((old) => old.filter((x) => x.key !== r.key))} aria-label={te("remove", { name: r.drug })} title={te("remove", { name: r.drug })} className={cx(icon, "hover:bg-danger-soft hover:text-danger")}>
                  <X aria-hidden className="size-4" />
                </button>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1.4fr_1.2fr_0.7fr] sm:pl-[2.125rem]">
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
            </li>
          ))}
        </ol>
      ) : null}
      {error ? (
        <p role="alert" className="text-[0.8125rem] font-medium text-danger">
          {tErr(error as never, result.messageValues as never)}
        </p>
      ) : null}
      <div className="space-y-2 rounded-[10px] border border-dashed border-border-strong p-3">
        <label htmlFor={`${id}-new`} className="block text-[0.875rem] font-medium">
          {te("add")}
        </label>
        <div className="flex gap-2 max-sm:flex-col">
          <input
            ref={box}
            id={`${id}-new`}
            value={text}
            autoComplete="off"
            spellCheck={false}
            placeholder={te("addPlaceholder")}
            onFocus={() => void load()}
            onChange={(e) => {
              setText(e.target.value);
              setUnread(false);
            }}
            onKeyDown={(e) => {
              // Enter adds the medicine, it never sends the whole template.
              if (e.key !== "Enter") return;
              e.preventDefault();
              add();
            }}
            className={cx(input, "flex-1")}
          />
          <button type="button" onClick={add} disabled={!text.trim()} className={buttonClass("secondary", "md", "shrink-0")}>
            <Plus aria-hidden className="size-4" /> {te("addButton")}
          </button>
        </div>
        {unread ? (
          <p role="alert" className="text-[0.8125rem] text-danger">
            {te("unread")}
          </p>
        ) : null}
        {offered.length ? (
          <ul tabIndex={0} aria-label={t("fromBase")} className="max-h-56 space-y-0.5 overflow-y-auto rounded-[8px] bg-accent-soft/40 p-1.5">
            {offered.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => {
                    const line = medicineQuickLine(m);
                    setChosen(line);
                    setText(`${line} `);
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
      </div>
      <div className="space-y-1.5 pt-2">
        <label htmlFor={`${id}-plan`} className="block text-[0.875rem] font-medium">
          {tErr("visitSheet.plan")} <span className="font-normal text-text-2">({tErr("common.optional")})</span>
        </label>
        <p id={`${id}-plan-hint`} className="text-[0.8125rem] text-text-2">
          {te("planHint")}
        </p>
        <textarea id={`${id}-plan`} name="plan" aria-describedby={`${id}-plan-hint`} rows={5} value={plan} onChange={(e) => setPlan(e.target.value)} className={cx(input, "h-auto min-h-24 resize-y py-2 leading-relaxed")} />
        {result.fieldErrors?.plan ? <p role="alert" className="text-[0.8125rem] font-medium text-danger">{tErr(result.fieldErrors.plan as never, result.messageValues as never)}</p> : null}
      </div>
    </fieldset>
  );
}
