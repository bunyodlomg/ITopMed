"use client";

import { Activity, CalendarClock, FlaskConical, Check, ClipboardCheck, ClipboardCopy, FileText, History, MessageSquareText, NotebookPen, PenLine, Pill, Printer, RotateCcw, Save, SlidersHorizontal, Sparkles, Stethoscope, Undo2, Zap } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { dateInWords } from "@/lib/local-date";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Form, useFormResult } from "@/components/ui/form";
import { buttonClass, cx } from "@/components/ui/primitives";
import type { FormState } from "@/lib/form-state";
import { appendLines, knowledgeFor, type DxKnowledge } from "@/lib/treatment-assist";
import { DEFAULT_LAYOUT, useSheetLayout, type SheetBlock, type SheetLayout } from "@/lib/sheet-layout";

/** The note fields each part of the sheet holds. */
const BLOCK_FIELDS: Partial<Record<SheetBlock, SheetField[]>> = {
  page: ["plan"],
  complaints: ["complaints"],
  history: ["history"],
  examination: ["examination"],
  dx: ["dxPrimary", "dxSecondary", "dxComplication"],
};
/** Only the parts the doctor has on get a template's or auto-fill's text (nothing is written out of sight). */
function onlyVisible<T extends Partial<Record<SheetField, string>>>(from: T, show: SheetLayout): T {
  const out = { ...from };
  for (const [b, fields] of Object.entries(BLOCK_FIELDS) as [SheetBlock, SheetField[]][]) if (!show[b]) for (const f of fields) delete out[f];
  return out;
}

/** What auto-fill works from (prepared on the server for this doctor and patient). */
export interface SheetAssist {
  /** Today's measurements as one examination line ("AQB 150/95 mm sim. ust., puls 82 …"). */
  vitalsLine: string;
  /** Numbers that show the measurements are already written (e.g. "150/95"). */
  vitalsMarker: string;
  /** The same line without the pressure, for a blank that already prints it ("А/Б 150/95"). */
  vitalsRest: string;
  /** Diagnosis to offer when the sheet has none: the patient's previous one, else a rule on today's measurements. */
  dx: string;
  /** The previous visit's accompanying diagnoses and complications (a returning patient keeps them). */
  dxSecondary?: string;
  dxComplication?: string;
  /** This doctor's own treatment knowledge, per diagnosis wording. */
  kb: DxKnowledge[];
}

/** The diagnosis lines on the sheet, for the treatment panel below the form (it lives outside this form). */
export const SHEET_DX_EVENT = "itm-sheet-dx";
/** Lines sent here (e.g. tests and diet written with the medicines) are added to the recommendations. */
export const SHEET_PLAN_EVENT = "itm-sheet-plan";

export type SheetField = "complaints" | "history" | "examination" | "dxPrimary" | "dxSecondary" | "dxComplication" | "plan";
export type SheetValues = Record<SheetField, string> & {
  nextVisitDate: string;
};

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
  /** Buttons outside the sheet (the papers) submit it through this id. */
  formId?: string;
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
  assist?: SheetAssist;
  /** Whose layout this is (the signed-in doctor): the parts of the page they keep on. */
  owner: string;
  /** Help mode texts for the sheet's own buttons. */
  help?: { autofill: string; phrases: string; save: string; finish: string };
}) {
  return (
    <Form id={props.formId} action={props.action} className="space-y-0">
      <SheetBody {...props} />
    </Form>
  );
}

function SheetBody({ slug, encounterId, initial, templates, previous, frequent, phrases, canFinish, minNextVisit, assist, owner, help }: Parameters<typeof VisitSheet>[0]) {
  const t = useTranslations("visitSheet");
  const locale = useLocale();
  const result = useFormResult();
  const [layout, setBlock, resetLayout] = useSheetLayout(owner);
  // A part with an error is shown even when switched off, so the doctor sees what to fix.
  const errOn = (...f: string[]) => f.some((k) => Boolean(result.fieldErrors?.[k]));
  const show: SheetLayout = {
    ...layout,
    page: layout.page || errOn("plan"),
    complaints: layout.complaints || errOn("complaints"),
    history: layout.history || errOn("history"),
    examination: layout.examination || errOn("examination"),
    dx: layout.dx || errOn("dxPrimary", "dxSecondary", "dxComplication"),
    next: layout.next || errOn("nextVisitDate"),
  };
  // Read by auto-fill and templates when they run (after the doctor's layout has loaded).
  const showRef = useRef(show);
  useEffect(() => {
    showRef.current = show;
  });
  const storeKey = `itm-sheet:${encounterId}`;
  const empty = FIELDS.every((f) => !initial[f].trim());
  // The page on top always opens empty (the doctor writes there); the other parts the doctor keeps on
  // open with the clinic's own text (its newest note template comes first), as the Word blank did.
  const [values, setValues] = useState<SheetValues>(() => (empty && templates.length ? fillEmpty(initial, onlyVisible(templates[0]!.values, { ...DEFAULT_LAYOUT, page: false })) : initial));
  const [applied, setApplied] = useState<SheetTemplate | null>(empty && templates.length ? templates[0]! : null);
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
  // Recommendations written together with the medicines (tests, diet) land in the plan, each line once.
  useEffect(() => {
    const on = (e: Event) => {
      const lines = ((e as CustomEvent<string[]>).detail ?? []).map((l) => l.trim()).filter(Boolean);
      if (!lines.length) return;
      setValues((old) => {
        const have = old.plan.split("\n").map((l) => l.trim().toLowerCase());
        const add = lines.filter((l) => !have.includes(l.toLowerCase()));
        if (!add.length) return old;
        const cur = old.plan.replace(/\s+$/, "");
        const next = { ...old, plan: [cur, ...add].filter(Boolean).join("\n") };
        try {
          localStorage.setItem(storeKey, JSON.stringify(next));
        } catch {
          /* ignore */
        }
        return next;
      });
      setDirty(true);
    };
    window.addEventListener(SHEET_PLAN_EVENT, on);
    return () => window.removeEventListener(SHEET_PLAN_EVENT, on);
  }, [storeKey]);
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
      return fillEmpty(cleared, onlyVisible(tpl.values, showRef.current));
    });
    setApplied(tpl);
    setDirty(true);
  };
  const copyPrevious = () => {
    if (!previous) return;
    setValues((old) => fillEmpty(old, previous));
    setDirty(true);
  };
  // Next visit in one click: today + n days (today = the earliest allowed date − 1).
  const inDays = (n: number) => {
    const d = new Date(`${minNextVisit}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1 + n);
    return d.toISOString().slice(0, 10);
  };
  // Auto-fill: only EMPTY parts get text (plan lines are appended once); one undo puts the sheet back.
  const [auto, setAuto] = useState<{ parts: string[]; before: SheetValues } | { parts: [] } | null>(null);
  const runAutoFill = (from: SheetValues, silent: boolean) => {
    if (!assist) return;
    const next = { ...from };
    const parts: string[] = [];
    const vis = showRef.current;
    const hasBp = Boolean(assist.vitalsMarker && next.examination.includes(assist.vitalsMarker));
    const line = hasBp ? assist.vitalsRest : assist.vitalsLine;
    if (vis.examination && line && !next.examination.includes(line)) {
      next.examination = next.examination.trim() ? `${line}\n${next.examination}` : line;
      parts.push(t("autoPartExam"));
    }
    let dxFilled = false;
    if (vis.dx && !next.dxPrimary.trim() && assist.dx.trim()) {
      next.dxPrimary = assist.dx;
      dxFilled = true;
    }
    // A returning patient: the accompanying diagnoses and complications of last time too, not only the main one.
    if (vis.dx && !next.dxSecondary.trim() && assist.dxSecondary?.trim()) {
      next.dxSecondary = assist.dxSecondary;
      dxFilled = true;
    }
    if (vis.dx && !next.dxComplication.trim() && assist.dxComplication?.trim()) {
      next.dxComplication = assist.dxComplication;
      dxFilled = true;
    }
    if (dxFilled) parts.push(t("autoPartDx"));
    const found = knowledgeFor([next.dxPrimary, next.dxSecondary].join("\n"), assist.kb);
    const planLines = found.flatMap((k) => k.planLines);
    // The clean page is only written into when the doctor asks (the button), never on opening.
    if (vis.page && !silent && planLines.length) {
      const p = appendLines(next.plan, planLines);
      if (p !== next.plan) {
        next.plan = p;
        parts.push(t("autoPartPlan"));
      }
    }
    const days = found.map((k) => k.nextDays).find((d): d is number => typeof d === "number" && d > 0);
    if (vis.next && !next.nextVisitDate && days) {
      next.nextVisitDate = inDays(days);
      parts.push(t("autoPartNext"));
    }
    if (!parts.length) {
      if (!silent) setAuto({ parts: [] });
      return;
    }
    setValues(next);
    // On opening, the fill is the blank itself (made again next time), not the doctor's unsaved work:
    // no "unsaved changes" warning before the doctor has typed anything.
    if (!silent) {
      try {
        localStorage.setItem(storeKey, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      setDirty(true);
    }
    setAuto({ parts, before: from });
  };
  const undoAuto = () => {
    if (auto && "before" in auto) {
      setValues(auto.before);
      try {
        localStorage.setItem(storeKey, JSON.stringify(auto.before));
      } catch {
        /* ignore */
      }
    }
    setAuto(null);
  };
  // A fresh sheet fills itself once on opening (the doctor only checks and corrects).
  const autoRan = useRef(false);
  useEffect(() => {
    if (autoRan.current || !assist || !empty || restored) return;
    try {
      // Unsaved text of this browser comes back instead (see above): never fill over it.
      if (localStorage.getItem(storeKey)) return;
    } catch {
      /* storage unavailable */
    }
    // Marked as done only when it really ran (a cancelled timer, e.g. React's double effect in development, retries).
    const id = setTimeout(() => {
      autoRan.current = true;
      runAutoFill(values, true);
    }, 0);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, after the restore check
  }, [restored]);
  // The treatment panel below follows the diagnosis as it is typed.
  const dxNow = [values.dxPrimary, values.dxSecondary].join("\n");
  useEffect(() => {
    (window as unknown as { __itmSheetDx?: string }).__itmSheetDx = dxNow;
    window.dispatchEvent(new CustomEvent(SHEET_DX_EVENT, { detail: dxNow }));
  }, [dxNow]);

  const toggle = (b: SheetBlock) => {
    const on = !layout[b];
    setBlock(b, on);
    if (on && applied) {
      const fields = BLOCK_FIELDS[b] ?? [];
      setValues((old) => {
        const next = { ...old };
        for (const f of fields) if (!next[f].trim() && applied.values[f]?.trim()) next[f] = applied.values[f]!;
        return next;
      });
    }
  };
  const hasText = (b: SheetBlock) => (BLOCK_FIELDS[b] ?? []).some((f) => values[f].trim() !== "") || (b === "next" && Boolean(values.nextVisitDate));
  const tAll = useTranslations();
  const tools: { b: SheetBlock; icon: typeof FileText; label: string }[] = [
    { b: "page", icon: NotebookPen, label: t("layout.page") },
    { b: "complaints", icon: MessageSquareText, label: t("sectionComplaints") },
    { b: "history", icon: History, label: t("history") },
    { b: "examination", icon: Stethoscope, label: t("sectionExam") },
    { b: "dx", icon: ClipboardCheck, label: t("sectionDx") },
    { b: "next", icon: CalendarClock, label: t("nextVisit") },
    { b: "studies", icon: Activity, label: t("layout.studies") },
    { b: "rxQuick", icon: PenLine, label: tAll("clinic.rx.quick.title") },
    { b: "rxAssist", icon: Zap, label: tAll("clinic.rx.quickTitle") },
    { b: "rxManual", icon: Pill, label: t("layout.rxManual") },
    { b: "lab", icon: FlaskConical, label: tAll("labRef.section") },
    { b: "papers", icon: Printer, label: t("papers") },
  ];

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

  const err = (f: string) => (result.fieldErrors?.[f] ? <span className="mt-1 block text-[0.8125rem] font-medium text-danger">{t("fieldError")}</span> : null);
  const filled = (...f: SheetField[]) => f.some((k) => values[k].trim() !== "");
  const sections = [
    { key: "page", on: show.page, label: t("layout.page"), done: filled("plan") },
    { key: "complaints", on: show.complaints || show.history, label: t("sectionComplaints"), done: filled("complaints", "history") },
    { key: "examination", on: show.examination, label: t("sectionExam"), done: filled("examination") },
    { key: "dx", on: show.dx, label: t("sectionDx"), done: filled("dxPrimary") },
  ].filter((x) => x.on);
  let n = 0;
  const num = () => ++n;
  const quick = [
    { n: 7, label: t("in1w") },
    { n: 14, label: t("in2w") },
    { n: 30, label: t("in1m") },
    { n: 90, label: t("in3m") },
  ];

  return (
    <div ref={formRef} onKeyDown={onKey} className="space-y-4">
      <input type="hidden" name="$slug" value={slug} />
      <input type="hidden" name="encounterId" value={encounterId} />

      {/* The doctor's own page: each part on or off with one click, remembered for next time */}
      <div role="group" aria-label={t("layout.title")} className="rounded-[16px] border border-border-strong bg-surface p-2 shadow-card">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="flex items-center gap-1.5 px-2 text-[0.8125rem] font-semibold text-text-2">
            <SlidersHorizontal aria-hidden className="size-4" /> {t("layout.title")}
          </span>
          {tools.map(({ b, icon: Icon, label }) => (
            <button
              key={b}
              type="button"
              aria-pressed={layout[b]}
              onClick={() => toggle(b)}
              title={layout[b] ? t("layout.hide", { part: label }) : t("layout.show", { part: label })}
              className={cx(
                "relative inline-flex min-h-10 items-center gap-1.5 rounded-[10px] border px-2.5 text-[0.84375rem] font-medium transition-colors",
                layout[b] ? "border-accent bg-accent-soft text-accent" : "border-border bg-surface-2 text-text-2 hover:border-accent hover:text-text",
              )}
            >
              <Icon aria-hidden className="size-4 shrink-0" />
              <span>{label}</span>
              {!layout[b] && hasText(b) ? (
                <>
                  <span aria-hidden className="size-2 rounded-full bg-warning" />
                  <span className="sr-only">{t("layout.hasText")}</span>
                </>
              ) : null}
            </button>
          ))}
          <button type="button" onClick={resetLayout} title={t("layout.resetHint")} className={buttonClass("ghost", "sm", "ml-auto")}>
            <RotateCcw aria-hidden className="size-4" /> {t("layout.reset")}
          </button>
        </div>
      </div>

      {templates.length > 1 || previous || restored || assist ? (
        <div className="flex flex-wrap items-center gap-2">
          {assist ? (
            <button type="button" onClick={() => runAutoFill(values, false)} title={t("autoFillHint")} data-help={help?.autofill} className={buttonClass("ghost", "sm")}>
              <Sparkles aria-hidden className="size-4" /> {t("autoFill")}
            </button>
          ) : null}
          {templates.length > 1 ? (
            <div role="group" aria-label={t("blank")} className="flex flex-wrap items-center gap-2">
              <span className="text-[0.8125rem] font-semibold text-text-2">{t("blank")}</span>
              {templates.map((tpl) => (
                <button key={tpl.id} type="button" aria-pressed={applied?.id === tpl.id} onClick={() => applyTemplate(tpl)} className={buttonClass(applied?.id === tpl.id ? "primary" : "secondary", "sm")}>
                  <FileText aria-hidden className="size-4" /> {tpl.name}
                </button>
              ))}
            </div>
          ) : null}
          {previous ? (
            <button type="button" onClick={copyPrevious} className={buttonClass("ghost", "sm", "sm:ml-auto")} title={t("copyPreviousHint")}>
              <ClipboardCopy aria-hidden className="size-4" /> {t("copyPrevious", { date: previous.when })}
            </button>
          ) : null}
          {restored ? <span className="text-[0.8125rem] font-medium text-warning">{t("restored")}</span> : null}
        </div>
      ) : null}

      {auto ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-border bg-surface-2 px-4 py-1.5 text-[0.84375rem] text-text-2">
          <span className="flex min-w-0 items-center gap-2">
            <Sparkles aria-hidden className="size-4 shrink-0 text-accent" />
            {auto.parts.length ? t("autoFilled", { list: auto.parts.join(", ") }) : t("autoNothing")}
          </span>
          {auto.parts.length ? (
            <button type="button" onClick={undoAuto} className={buttonClass("ghost", "sm")}>
              <Undo2 aria-hidden className="size-4" /> {t("autoUndo")}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* The sheet of paper: a clean page on top, then only the parts this doctor keeps on */}
      <div className="divide-y divide-border-strong overflow-hidden rounded-[18px] border border-border-strong bg-surface shadow-card">
        {show.page ? (
          <section aria-label={t("layout.page")} className="px-4 py-5 sm:px-8 sm:py-7">
            <SheetArea name="plan" label={t("layout.page")} hideLabel page value={values.plan} onChange={set} rows={12} placeholder={t("layout.pagePlaceholder")} />
            {err("plan")}
          </section>
        ) : null}

        {show.complaints || show.history ? (
          <Section n={num()} title={t("sectionComplaints")} done={filled("complaints", "history")}>
            {show.complaints ? (
              <>
                <SheetArea name="complaints" label={t("complaints")} value={values.complaints} onChange={set} rows={2} chips={phrases.complaints} onChip={addPhrase} chipsLabel={t("phrases")} chipsHelp={help?.phrases} placeholder={t("phComplaints")} />
                {err("complaints")}
              </>
            ) : null}
            {show.history ? <SheetArea name="history" label={t("history")} value={values.history} onChange={set} rows={2} placeholder={t("phHistory")} /> : null}
          </Section>
        ) : null}

        {show.examination ? (
          <Section n={num()} title={t("sectionExam")} done={filled("examination")}>
            <SheetArea name="examination" label={t("examination")} hideLabel value={values.examination} onChange={set} rows={4} chips={phrases.examination} onChip={addPhrase} chipsLabel={t("phrases")} chipsHelp={help?.phrases} placeholder={t("phExam")} />
          </Section>
        ) : null}

        {show.dx ? (
          <Section n={num()} title={t("sectionDx")} done={filled("dxPrimary")} accent>
          <SheetArea name="dxPrimary" label={t("dxPrimary")} value={values.dxPrimary} onChange={set} rows={1} hint={t("dxHint")} strong placeholder={t("phDx")} />
          {err("dxPrimary")}
          {frequent.length ? (
            <div>
              <p className="mb-1.5 text-[0.8125rem] font-medium text-text-2">{t("frequent")}</p>
              <div className="flex flex-wrap gap-1.5">
                {frequent.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => addLine("dxPrimary", d)}
                    className="max-w-full truncate rounded-full border border-border-strong bg-surface-2 px-3 py-1.5 text-left text-[0.8125rem] font-medium text-text hover:border-accent hover:text-accent"
                  >
                    + {d}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <div className="grid gap-4 md:grid-cols-2">
            <SheetArea name="dxSecondary" label={t("dxSecondary")} value={values.dxSecondary} onChange={set} rows={1} />
            <SheetArea name="dxComplication" label={t("dxComplication")} value={values.dxComplication} onChange={set} rows={1} />
          </div>
          {err("dxSecondary")}
          {err("dxComplication")}
          </Section>
        ) : null}

        {show.next ? (
          <Section n={num()} title={t("nextVisit")} done={Boolean(values.nextVisitDate)}>
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="sheet-next" className="sr-only">
              {t("nextVisit")}
            </label>
            <input
              id="sheet-next"
              type="date"
              name="nextVisitDate"
              min={minNextVisit}
              value={values.nextVisitDate}
              onChange={(e) => set("nextVisitDate", e.target.value)}
              className="h-10 rounded-[var(--radius-control)] border border-border-strong bg-surface-2 px-3 text-[0.9375rem] text-text focus:border-accent focus:outline-none focus:ring-4 focus:ring-[var(--focus)]"
            />
            {quick.map((q) => {
              const on = values.nextVisitDate === inDays(q.n);
              return (
                <button
                  key={q.n}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set("nextVisitDate", inDays(q.n))}
                  className={cx("h-10 rounded-full border px-3 text-[0.84375rem] font-medium", on ? "border-accent bg-accent-soft text-accent" : "border-border-strong bg-surface-2 text-text hover:border-accent")}
                >
                  {q.label}
                </button>
              );
            })}
            {values.nextVisitDate ? <span className="text-[0.875rem] font-semibold text-accent">{dateInWords(values.nextVisitDate, locale)}</span> : null}
            {values.nextVisitDate ? (
              <button type="button" onClick={() => set("nextVisitDate", "")} className="min-h-10 px-1 text-[0.8125rem] text-text-2 hover:text-danger">
                {t("clear")}
              </button>
            ) : null}
          </div>
          {err("nextVisitDate")}
          </Section>
        ) : null}
      </div>
      {/* Parts switched off keep their text: it is saved (and printed) as it was. */}
      {!show.page ? <input type="hidden" name="plan" value={values.plan} /> : null}
      {!show.complaints ? <input type="hidden" name="complaints" value={values.complaints} /> : null}
      {!show.history ? <input type="hidden" name="history" value={values.history} /> : null}
      {!show.examination ? <input type="hidden" name="examination" value={values.examination} /> : null}
      {!show.dx ? (
        <>
          <input type="hidden" name="dxPrimary" value={values.dxPrimary} />
          <input type="hidden" name="dxSecondary" value={values.dxSecondary} />
          <input type="hidden" name="dxComplication" value={values.dxComplication} />
        </>
      ) : null}
      {!show.next ? <input type="hidden" name="nextVisitDate" value={values.nextVisitDate} /> : null}

      {/* Always in reach: what is filled, save and finish */}
      <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-[18px] border border-border-strong bg-surface px-3 py-2.5 sm:px-4 sm:py-3 shadow-[0_8px_28px_rgb(0_0_0/0.18)] max-lg:bottom-[calc(64px+env(safe-area-inset-bottom))]">
        <div className="min-w-0 flex-1 space-y-1">
          <ol aria-label={t("progress")} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem]">
            {sections.map((s, i) => (
              <li key={s.key} className={cx("flex items-center gap-1.5", s.done ? "font-medium text-success" : "text-text-2")}>
                <span aria-hidden className={cx("grid size-5 place-items-center rounded-full text-[0.6875rem] font-bold", s.done ? "bg-success-soft" : "border border-border-strong")}>
                  {s.done ? <Check className="size-3.5" /> : i + 1}
                </span>
                <span className="max-sm:sr-only">{s.label}</span>
                <span className="sr-only">{s.done ? t("filled") : t("empty")}</span>
              </li>
            ))}
          </ol>
          <p className={cx("text-[0.78125rem]", dirty ? "font-semibold text-warning" : "text-text-2 max-sm:sr-only")} role="status">
            {dirty ? `● ${t("unsaved")}` : t("keys")}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
          <button name="op" value="draft" data-help={help?.save} className={buttonClass("secondary", "lg")}>
            <Save aria-hidden className="size-4" /> {t("save")}
          </button>
          {canFinish ? (
            <button name="op" value="finish" data-help={help?.finish} className={buttonClass("primary", "lg")}>
              <Check aria-hidden className="size-4" /> {t("finish")}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** One numbered part of the sheet; a tick once something is written in it. */
function Section({ n, title, done, accent, children }: { n: number; title: string; done: boolean; accent?: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={`sheet-sec-${n}`} className={cx("space-y-3 px-4 py-5 sm:px-7 sm:py-6", accent && "bg-accent-soft/40")}>
      <h2 id={`sheet-sec-${n}`} className="flex items-center gap-2.5 text-[1.0625rem] font-semibold tracking-[-0.01em] text-text">
        <span aria-hidden className={cx("grid size-7 shrink-0 place-items-center rounded-full text-[0.8125rem] font-bold", done ? "bg-success-soft text-success" : "bg-accent-soft text-accent")}>
          {done ? <Check className="size-4" /> : n}
        </span>
        {title}
      </h2>
      {children}
    </section>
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
  chipsHelp,
  placeholder,
  hideLabel,
  page,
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
  chipsHelp?: string;
  placeholder?: string;
  /** The section heading already names the field (screen readers still get the label). */
  hideLabel?: boolean;
  /** The clean page on top: a large writing area like a Word page. */
  page?: boolean;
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
  const hasChips = Boolean(chips?.length && onChip);
  return (
    <div>
      {hideLabel && !hasChips ? (
        <label htmlFor={id} className="sr-only">
          {label}
        </label>
      ) : (
        <div className={cx("mb-1.5 flex flex-wrap items-baseline justify-between gap-2", hideLabel && "-mt-10 ml-auto w-fit")}>
          <label htmlFor={id} className={cx("text-[0.875rem] font-semibold text-text", hideLabel && "sr-only")}>
            {label}
          </label>
          {hasChips ? (
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-help={chipsHelp} className="ml-auto min-h-10 rounded-full px-2 text-[0.8125rem] font-medium text-accent hover:bg-accent-soft hover:underline">
              {chipsLabel}
            </button>
          ) : null}
        </div>
      )}
      {open && chips && onChip ? (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {chips.map((p) => (
            <button key={p} type="button" onClick={() => onChip(name, p)} className="rounded-full border border-border-strong bg-surface-2 px-3 py-1.5 text-[0.8125rem] text-text hover:border-accent hover:text-accent">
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
        placeholder={placeholder}
        className={cx(
          "block w-full resize-none overflow-hidden rounded-[10px] border text-text transition-[background-color,border-color] placeholder:text-text-3 hover:border-text-3 focus:border-accent focus:bg-surface focus:outline-none focus:ring-4 focus:ring-[var(--focus)]",
          page ? "min-h-[45vh] border-border bg-surface px-5 py-4 text-[1.0625rem] leading-[1.7]" : "border-border-strong bg-surface-2 px-3 py-2.5 text-[1rem] leading-[1.6]",
          strong && "font-semibold",
        )}
      />
      {hint ? <p className="mt-1 text-[0.8125rem] text-text-2">{hint}</p> : null}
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
