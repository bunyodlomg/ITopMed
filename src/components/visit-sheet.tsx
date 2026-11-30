"use client";

import { Check, ClipboardCopy, FileText, Plus, Save } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Form, useFormResult } from "@/components/ui/form";
import { buttonClass, cx } from "@/components/ui/primitives";
import type { FormState } from "@/lib/form-state";

export type SheetField = "complaints" | "history" | "examination" | "dxPrimary" | "dxSecondary" | "dxComplication" | "plan";
export type SheetValues = Record<SheetField, string> & { nextVisitDate: string };

export interface SheetTemplate {
  id: string;
  name: string;
  /** Note sections of the template (complaints, history, examination, plan; assessment → dxPrimary). */
  values: Partial<Record<SheetField, string>>;
}

const FIELDS: SheetField[] = ["complaints", "history", "examination", "dxPrimary", "dxSecondary", "dxComplication", "plan"];

/**
 * The doctor's visit sheet as one sheet of paper, the way it was filled in
 * Word: the blank opens already filled with the clinic's own text (its note
 * template), the doctor types over it, and one button saves. Nothing else on
 * the page competes with it.
 *  - Ctrl+S saves, Ctrl+Enter finishes the visit;
 *  - unsaved text is kept in this browser (a closed tab loses nothing) until saved;
 *  - "From the last visit" fills only EMPTY fields from the patient's previous sheet;
 *  - frequent diagnoses are one click (added as a new line).
 */
export function VisitSheet(props: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  slug: string;
  encounterId: string;
  initial: SheetValues;
  templates: SheetTemplate[];
  previous: (SheetValues & { when: string }) | null;
  frequent: string[];
  phrases: { complaints: string[]; examination: string[] };
  canFinish: boolean;
  minNextVisit: string;
}) {
  return (
    <Form action={props.action} className="space-y-0">
      <SheetBody {...props} />
    </Form>
  );
}

function SheetBody({ slug, encounterId, initial, templates, previous, frequent, phrases, canFinish, minNextVisit }: Parameters<typeof VisitSheet>[0]) {
  const t = useTranslations("visitSheet");
  const result = useFormResult();
  const storeKey = `itm-sheet:${encounterId}`;
  const empty = FIELDS.every((f) => !initial[f].trim());
  // A blank sheet opens with the clinic's own text (its newest note template comes first), as the Word blank did.
  const [values, setValues] = useState<SheetValues>(() => (empty && templates.length ? fillEmpty(initial, templates[0]!.values) : initial));
  const [applied, setApplied] = useState<SheetTemplate | null>(empty && templates.length ? templates[0]! : null);
  const [showHistory, setShowHistory] = useState(Boolean(initial.history.trim()));
  const [restored, setRestored] = useState(false);
  const [dirty, setDirty] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);

  // Unsaved text from this browser (e.g. the tab was closed) comes back once.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as Partial<SheetValues>;
      const next = { ...values };
      let changed = false;
      for (const f of [...FIELDS, "nextVisitDate"] as const) {
        if (typeof saved[f] === "string" && saved[f] !== next[f]) {
          next[f] = saved[f]!;
          changed = true;
        }
      }
      if (changed) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore from this browser's storage
        setValues(next);
        setRestored(true);
        setDirty(true);
        if (next.history.trim()) setShowHistory(true);
      }
    } catch {
      /* storage unavailable: nothing to restore */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on first render
  }, []);

  // Saved on the server: the browser copy is no longer needed.
  useEffect(() => {
    if (result.ok) {
      try {
        localStorage.removeItem(storeKey);
      } catch {
        /* ignore */
      }
      // eslint-disable-next-line react-hooks/set-state-in-effect -- reflects the server's answer
      setDirty(false);
    }
  }, [result.nonce, result.ok, storeKey]);

  const set = (f: keyof SheetValues, v: string) => {
    setValues((old) => {
      const next = { ...old, [f]: v };
      try {
        localStorage.setItem(storeKey, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
    setDirty(true);
  };
  const addLine = (f: SheetField, line: string) => {
    const cur = values[f].replace(/\s+$/, "");
    if (cur.split("\n").some((l) => l.trim().toLowerCase() === line.trim().toLowerCase())) return;
    set(f, cur ? `${cur}\n${line}` : line);
  };
  const addPhrase = (f: SheetField, p: string) => {
    const cur = values[f].replace(/\s+$/, "");
    set(f, cur ? (/[.,;:]$/.test(cur) ? `${cur} ${p}` : `${cur}, ${p}`) : p);
  };
  /** Another template: fields still holding the previous template's untouched text are swapped, the doctor's own text stays. */
  const applyTemplate = (tpl: SheetTemplate) => {
    setValues((old) => {
      const cleared = { ...old };
      if (applied) for (const f of FIELDS) if ((applied.values[f] ?? "").trim() && cleared[f] === applied.values[f]) cleared[f] = "";
      return fillEmpty(cleared, tpl.values);
    });
    setApplied(tpl);
    setDirty(true);
  };
  const copyPrevious = () => {
    if (!previous) return;
    setValues((old) => fillEmpty(old, previous));
    if (previous.history.trim()) setShowHistory(true);
    setDirty(true);
  };
  const submit = (op: "draft" | "finish") => {
    const btn = formRef.current?.querySelector<HTMLButtonElement>(`button[value="${op}"]`);
    btn?.click();
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      submit("draft");
    } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && canFinish) {
      e.preventDefault();
      submit("finish");
    }
  };

  const err = (f: string) => (result.fieldErrors?.[f] ? <span className="mt-1 block text-[13px] font-medium text-danger">{t("fieldError")}</span> : null);

  return (
    <div ref={formRef} onKeyDown={onKey} className="space-y-4">
      <input type="hidden" name="$slug" value={slug} />
      <input type="hidden" name="encounterId" value={encounterId} />

      {templates.length > 1 || previous || restored ? (
        <div className="flex flex-wrap items-center gap-2">
          {templates.length > 1
            ? templates.map((tpl) => (
                <button key={tpl.id} type="button" aria-pressed={applied?.id === tpl.id} onClick={() => applyTemplate(tpl)} className={buttonClass(applied?.id === tpl.id ? "primary" : "secondary", "sm")}>
                  <FileText aria-hidden className="size-4" /> {tpl.name}
                </button>
              ))
            : null}
          {previous ? (
            <button type="button" onClick={copyPrevious} className={buttonClass("secondary", "sm")} title={t("copyPreviousHint")}>
              <ClipboardCopy aria-hidden className="size-4" /> {t("copyPrevious", { date: previous.when })}
            </button>
          ) : null}
          {restored ? <span className="text-[13px] font-medium text-warning">{t("restored")}</span> : null}
        </div>
      ) : null}

      {/* The sheet of paper */}
      <div className="rounded-[18px] border border-border bg-surface px-4 py-5 shadow-card sm:px-8 sm:py-7">
        <div className="space-y-5">
          <SheetArea name="complaints" label={t("complaints")} value={values.complaints} onChange={set} rows={2} chips={phrases.complaints} onChip={addPhrase} chipsLabel={t("phrases")} />
          {err("complaints")}
          {showHistory ? (
            <SheetArea name="history" label={t("history")} value={values.history} onChange={set} rows={2} />
          ) : (
            <button type="button" onClick={() => setShowHistory(true)} className="inline-flex min-h-9 items-center gap-1.5 text-[14px] font-medium text-accent hover:underline">
              <Plus aria-hidden className="size-4" /> {t("addHistory")}
            </button>
          )}
          {!showHistory ? <input type="hidden" name="history" value={values.history} /> : null}
          <SheetArea name="examination" label={t("examination")} value={values.examination} onChange={set} rows={4} chips={phrases.examination} onChip={addPhrase} chipsLabel={t("phrases")} />

          <div className="space-y-3 rounded-[14px] bg-sunken/60 p-3 sm:p-4">
            <SheetArea name="dxPrimary" label={t("dxPrimary")} value={values.dxPrimary} onChange={set} rows={1} hint={t("dxHint")} strong />
            {err("dxPrimary")}
            {frequent.length ? (
              <div>
                <p className="mb-1.5 text-[12.5px] font-medium text-text-2">{t("frequent")}</p>
                <div className="flex flex-wrap gap-1.5">
                  {frequent.map((d) => (
                    <button key={d} type="button" onClick={() => addLine("dxPrimary", d)} className="max-w-full truncate rounded-full border border-border bg-surface px-3 py-1.5 text-left text-[13px] hover:border-accent hover:text-accent">
                      + {d}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="grid gap-3 md:grid-cols-2">
              <SheetArea name="dxSecondary" label={t("dxSecondary")} value={values.dxSecondary} onChange={set} rows={1} />
              <SheetArea name="dxComplication" label={t("dxComplication")} value={values.dxComplication} onChange={set} rows={1} />
            </div>
            {err("dxSecondary")}
            {err("dxComplication")}
          </div>

          <SheetArea name="plan" label={t("plan")} value={values.plan} onChange={set} rows={5} hint={t("planHint")} />
          {err("plan")}

          <label className="flex flex-wrap items-center gap-3">
            <span className="text-[14px] font-semibold">{t("nextVisit")}</span>
            <input type="date" name="nextVisitDate" min={minNextVisit} value={values.nextVisitDate} onChange={(e) => set("nextVisitDate", e.target.value)} className="h-11 rounded-[var(--radius-control)] border border-border-strong bg-surface px-3 text-[15px] focus:border-accent focus:outline-none focus:ring-4 focus:ring-[var(--focus)]" />
            {values.nextVisitDate ? (
              <button type="button" onClick={() => set("nextVisitDate", "")} className="text-[13px] text-text-3 hover:text-danger">
                {t("clear")}
              </button>
            ) : null}
          </label>
          {err("nextVisitDate")}
        </div>
      </div>

      {/* Always in reach: save and finish */}
      <div className="sticky bottom-0 z-10 -mx-1 flex flex-wrap items-center justify-end gap-2 rounded-[18px] bg-frame/95 px-1 py-3 backdrop-blur supports-[backdrop-filter]:bg-frame/80 max-lg:bottom-[calc(56px+env(safe-area-inset-bottom))]">
        <span className={cx("mr-auto text-[13px]", dirty ? "font-medium text-warning" : "text-text-3")} role="status">
          {dirty ? t("unsaved") : t("keys")}
        </span>
        <button name="op" value="draft" className={buttonClass("secondary", "lg")}>
          <Save aria-hidden className="size-4" /> {t("save")}
        </button>
        {canFinish ? (
          <button name="op" value="finish" className={buttonClass("primary", "lg")}>
            <Check aria-hidden className="size-4" /> {t("finish")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function SheetArea({
  name,
  label,
  value,
  onChange,
  rows,
  hint,
  strong,
  chips,
  onChip,
  chipsLabel,
}: {
  name: SheetField;
  label: string;
  value: string;
  onChange: (f: SheetField, v: string) => void;
  rows: number;
  hint?: string;
  strong?: boolean;
  chips?: string[];
  onChip?: (f: SheetField, p: string) => void;
  chipsLabel?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [open, setOpen] = useState(false);
  // Grows with the text, like a page: no inner scrollbars.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [value]);
  const id = `sheet-${name}`;
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <label htmlFor={id} className={cx("text-[15px] font-semibold", strong && "text-[16px]")}>
          {label}
        </label>
        {chips?.length && onChip ? (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="text-[13px] font-medium text-accent hover:underline">
            {chipsLabel}
          </button>
        ) : null}
      </div>
      {open && chips && onChip ? (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {chips.map((p) => (
            <button key={p} type="button" onClick={() => onChip(name, p)} className="rounded-full border border-border bg-surface-2 px-3 py-1.5 text-[13px] hover:border-accent hover:text-accent">
              + {p}
            </button>
          ))}
        </div>
      ) : null}
      <textarea
        ref={ref}
        id={id}
        name={name}
        value={value}
        onChange={(e) => onChange(name, e.target.value)}
        rows={rows}
        maxLength={10_000}
        spellCheck={false}
        className={cx(
          "block w-full resize-none overflow-hidden rounded-[10px] border border-transparent bg-sunken/40 px-3 py-2 text-[16px] leading-[1.6] text-text transition-[background-color,border-color] hover:border-border focus:border-accent focus:bg-surface focus:outline-none focus:ring-4 focus:ring-[var(--focus)]",
          strong && "font-semibold",
        )}
      />
      {hint ? <p className="mt-1 text-[12.5px] text-text-3">{hint}</p> : null}
    </div>
  );
}

function fillEmpty<T extends Partial<Record<SheetField, string>>>(cur: SheetValues, from: T): SheetValues {
  const next = { ...cur };
  for (const f of FIELDS) {
    const v = from[f];
    if (typeof v === "string" && v.trim() && !next[f].trim()) next[f] = v;
  }
  return next;
}
