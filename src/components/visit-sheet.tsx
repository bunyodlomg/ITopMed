"use client";

import { Activity, AArrowDown, AArrowUp, CalendarClock, CalendarDays, Check, ChevronDown, ClipboardCheck, ClipboardCopy, FileText, FlaskConical, History, LayoutList, List, ListOrdered, MessageSquareText, PenLine, Pill, Printer, Redo2, RotateCcw, Save, Sparkles, Stethoscope, Undo2, Zap } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { dateInWords } from "@/lib/local-date";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Form, useFormResult } from "@/components/ui/form";
import { buttonClass, cx, moreItemClass } from "@/components/ui/primitives";
import type { FormState } from "@/lib/form-state";
import { appendLines, knowledgeFor, type DxKnowledge } from "@/lib/treatment-assist";
import { rxPaperLine, type RxPaperWords } from "@/lib/rx";
import { readLayout, useSheetLayout, useSheetZoom, ZOOM_STEPS, type SheetBlock, type SheetLayout } from "@/lib/sheet-layout";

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
  /** Papers of this visit the doctor may print (the sheet is saved first): path under the visit and name. */
  papers?: { path: string; name: string }[];
  /** May keep the page as one of the clinic's templates ("Save as template"). */
  canSaveTemplate?: boolean;
  /** Help mode texts for the sheet's own buttons. */
  help?: { autofill: string; phrases: string; save: string; finish: string };
}) {
  return (
    <Form id={props.formId} action={props.action} className="space-y-0">
      <SheetBody {...props} />
    </Form>
  );
}

function SheetBody({ slug, encounterId, initial, templates, previous, frequent, phrases, canFinish, minNextVisit, assist, owner, papers = [], canSaveTemplate, help }: Parameters<typeof VisitSheet>[0]) {
  const t = useTranslations("visitSheet");
  const locale = useLocale();
  const result = useFormResult();
  const [layout, setBlock, resetLayout] = useSheetLayout(owner);
  // A part with an error is shown even when switched off, so the doctor sees what to fix.
  const errOn = (...f: string[]) => f.some((k) => Boolean(result.fieldErrors?.[k]));
  const show: SheetLayout = {
    ...layout,
    // The page is the work window itself: always there.
    page: true,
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
  // The page opens empty (the doctor writes there); parts the doctor keeps on get the clinic's own
  // text (its newest note template comes first) once this doctor's layout is read, below.
  const [values, setValues] = useState<SheetValues>(initial);
  const [applied, setApplied] = useState<SheetTemplate | null>(empty && templates.length ? templates[0]! : null);
  const [restored, setRestored] = useState(false);
  const [dirty, setDirty] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);

  // Unsaved text from this browser (e.g. the tab was closed) comes back once.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(storeKey);
      if (!raw) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- the blank for the parts this doctor keeps on (their layout is only known in the browser)
        if (empty && applied) setValues((v) => fillEmpty(v, onlyVisible(applied.values, { ...readLayout(owner), page: false })));
        return;
      }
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
        return;
      }
      if (empty && applied) setValues((v) => fillEmpty(v, onlyVisible(applied.values, { ...readLayout(owner), page: false })));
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
  const partGroups: { title: string; items: { b: SheetBlock; icon: typeof FileText; label: string }[] }[] = [
    {
      title: t("ribbon.groupNote"),
      items: [
        { b: "complaints", icon: MessageSquareText, label: t("complaints") },
        { b: "history", icon: History, label: t("history") },
        { b: "examination", icon: Stethoscope, label: t("sectionExam") },
        { b: "dx", icon: ClipboardCheck, label: t("sectionDx") },
        { b: "next", icon: CalendarClock, label: t("nextVisit").replace(/[:：]\s*$/, "") },
      ],
    },
    {
      title: t("ribbon.groupRx"),
      items: [
        { b: "rxQuick", icon: PenLine, label: tAll("clinic.rx.quick.title") },
        { b: "rxAssist", icon: Zap, label: tAll("clinic.rx.quickTitle") },
        { b: "rxManual", icon: Pill, label: t("layout.rxManual") },
      ],
    },
    {
      title: t("ribbon.groupOther"),
      items: [
        { b: "studies", icon: Activity, label: t("layout.studies") },
        { b: "lab", icon: FlaskConical, label: tAll("labRef.section") },
        { b: "papers", icon: Printer, label: t("papers") },
      ],
    },
  ];
  const partsOn = partGroups.flatMap((g) => g.items).filter((i) => layout[i.b] && i.b !== "page").length;

  // Word-like editing of the page (the browser's own undo keeps working).
  const [zoom, setZoom] = useSheetZoom();
  const zi = (ZOOM_STEPS as readonly number[]).indexOf(zoom);
  const pageEl = () => document.getElementById("sheet-plan") as HTMLTextAreaElement | null;
  const keep = (e: ReactMouseEvent) => e.preventDefault(); // the page keeps its cursor and selection
  const edit = (cmd: "undo" | "redo") => {
    const el = pageEl();
    if (!el) return;
    el.focus();
    exec(cmd);
  };
  const listify = (kind: "num" | "dot") => {
    const el = pageEl();
    if (!el) return;
    const v = el.value;
    const a = v.lastIndexOf("\n", el.selectionStart - 1) + 1;
    let b = v.indexOf("\n", el.selectionEnd);
    if (b < 0) b = v.length;
    const lines = v.slice(a, b).split("\n");
    const re = kind === "num" ? /^\s*\d+[.)]\s+/ : /^\s*[•\-–]\s+/;
    const written = lines.filter((l) => l.trim());
    const undo = written.length > 0 && written.every((l) => re.test(l));
    let i = 0;
    const out = written.length
      ? lines
          .map((l) => {
            const bare = l.replace(/^\s*(\d+[.)]|[•\-–])\s+/, "");
            if (undo || !l.trim()) return undo ? bare : l;
            i++;
            return (kind === "num" ? `${i}. ` : "• ") + bare;
          })
          .join("\n")
      : kind === "num"
        ? "1. "
        : "• ";
    typeInto(el, a, b, out, (nv) => set("plan", nv));
  };
  const insertDate = () => {
    const el = pageEl();
    if (!el) return;
    const d = new Date();
    const txt = `${String(d.getDate()).padStart(2, "0")}.${String(d.getMonth() + 1).padStart(2, "0")}.${d.getFullYear()}`;
    typeInto(el, el.selectionStart, el.selectionEnd, txt, (nv) => set("plan", nv));
  };
  const words = values.plan.trim() ? values.plan.trim().split(/\s+/).length : 0;

  // Smart templates: the clinic's own blanks and this doctor's usual treatment per diagnosis.
  const tRx = useTranslations("clinic.rx");
  const paperWords: RxPaperWords = {
    tabPrefix: tRx("paper.tabPrefix"),
    tabShort: tRx("paper.tabShort"),
    perDay: (count) => tRx("paper.perDay", { count }),
    at: (times) => tRx("paper.at", { times }),
    days: (count) => tRx("days", { count }),
    months: (count) => tRx("months", { count }),
  };
  const pageTemplates = templates.filter((x) => Object.values(x.values).some((v) => v?.trim()));
  const mine = [...(assist?.kb ?? [])].filter((k) => k.meds.length || k.planLines.length).sort((a, b) => b.uses - a.uses).slice(0, 12);
  const [tplName, setTplName] = useState("");
  /** Lines added to the page, numbered on from the page's own list; the cursor lands on the first blank (___). */
  const putOnPage = (lines: string[]) => {
    const cur = values.plan.replace(/\s+$/, "");
    const nums = [...cur.matchAll(/^\s*(\d{1,2})[.)]\s/gm)].map((m) => Number(m[1]));
    let n = nums.length ? Math.max(...nums) : 0;
    const add = lines.map((l) => l.trim()).filter(Boolean).map((l) => (/^\s*\d{1,2}[.)]\s/.test(l) ? l : `${++n}. ${l}`));
    if (!add.length) return;
    const next = [cur, ...add].filter(Boolean).join("\n");
    set("plan", next);
    requestAnimationFrame(() => {
      const el = pageEl();
      if (!el) return;
      el.focus();
      const from = cur.length;
      const blank = /_{2,}/.exec(next.slice(from));
      if (blank) el.setSelectionRange(from + blank.index, from + blank.index + blank[0].length);
      else el.setSelectionRange(next.length, next.length);
    });
  };
  const takeMine = (k: DxKnowledge) => {
    putOnPage([...k.meds.map((m) => rxPaperLine({ ...m, durationDays: Number(m.durationDays) || null }, paperWords)), ...k.planLines]);
    if (!values.dxPrimary.trim()) set("dxPrimary", k.dx);
    if (!layout.dx) setBlock("dx", true);
  };
  const takeTemplate = (tpl: SheetTemplate) => {
    applyTemplate(tpl);
    requestAnimationFrame(() => pageEl()?.focus());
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

  const err = (f: string) => (result.fieldErrors?.[f] ? <span className="mt-1 block text-[0.8125rem] font-medium text-danger">{t("fieldError")}</span> : null);
  const filled = (...f: SheetField[]) => f.some((k) => values[k].trim() !== "");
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

      {/* The toolbar, as in Word: edit · insert · view · print · save. Stays on top while writing. */}
      <div className="sticky top-[4.5rem] z-20 lg:top-[5.5rem] xl:top-[5.75rem]">
        <div role="group" aria-label={t("ribbon.title")} className="flex flex-wrap items-stretch gap-x-0.5 gap-y-1.5 rounded-[16px] border border-border-strong bg-surface px-1.5 py-1.5 shadow-card">
          <RibbonGroup label={t("ribbon.edit")}>
            <ToolButton label={t("ribbon.undo")} kbd="Ctrl+Z" onMouseDown={keep} onClick={() => edit("undo")} icon={Undo2} />
            <ToolButton label={t("ribbon.redo")} kbd="Ctrl+Y" onMouseDown={keep} onClick={() => edit("redo")} icon={Redo2} />
            <ToolButton label={t("ribbon.numbered")} onMouseDown={keep} onClick={() => listify("num")} icon={ListOrdered} />
            <ToolButton label={t("ribbon.bullets")} onMouseDown={keep} onClick={() => listify("dot")} icon={List} />
            <ToolButton label={t("ribbon.date")} onMouseDown={keep} onClick={insertDate} icon={CalendarDays} />
          </RibbonGroup>
          <RibbonSep />
          <RibbonGroup label={t("ribbon.insert")}>
            <RibbonMenu icon={LayoutList} label={t("ribbon.parts")} badge={partsOn || undefined}>
              {partGroups.map((g) => (
                <div key={g.title} role="group" aria-label={g.title} className="py-1 first:pt-0">
                  <p className="px-3 pb-1 pt-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.04em] text-text-3">{g.title}</p>
                  {g.items.map(({ b, icon: Icon, label }) => (
                    <button key={b} type="button" aria-pressed={layout[b]} onClick={() => toggle(b)} className={cx(moreItemClass, layout[b] && "text-accent")}>
                      <span aria-hidden className={cx("grid size-5 shrink-0 place-items-center rounded-[6px] border", layout[b] ? "border-accent bg-accent-solid text-on-accent" : "border-border-strong")}>
                        {layout[b] ? <Check className="size-3.5" /> : null}
                      </span>
                      <Icon aria-hidden className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1">{label}</span>
                      {!layout[b] && hasText(b) ? (
                        <>
                          <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
                          <span className="sr-only">{t("layout.hasText")}</span>
                        </>
                      ) : null}
                    </button>
                  ))}
                </div>
              ))}
              <div className="border-t border-border pt-1">
                <button type="button" onClick={resetLayout} title={t("layout.resetHint")} className={moreItemClass}>
                  <RotateCcw aria-hidden className="size-4" /> {t("layout.reset")}
                </button>
              </div>
            </RibbonMenu>
            <RibbonMenu icon={FileText} label={t("tpl.menu")}>
              {mine.length ? (
                <div role="group" aria-label={t("tpl.mine")} className="pb-1">
                  <p className="px-3 pb-1 pt-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.04em] text-text-3">{t("tpl.mine")}</p>
                  {mine.map((k) => (
                    <button key={k.dx} type="button" onClick={() => takeMine(k)} className={moreItemClass}>
                      <Sparkles aria-hidden className="size-4 shrink-0 text-accent" />
                      <span className="min-w-0 flex-1">{k.dx}</span>
                      <span className="shrink-0 text-[0.75rem] text-text-3">{t("tpl.uses", { count: k.uses })}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {pageTemplates.length ? (
                <div role="group" aria-label={t("tpl.clinic")} className="border-t border-border py-1 first:border-0">
                  <p className="px-3 pb-1 pt-1.5 text-[0.75rem] font-semibold uppercase tracking-[0.04em] text-text-3">{t("tpl.clinic")}</p>
                  {pageTemplates.map((tpl) => (
                    <button key={tpl.id} type="button" aria-pressed={applied?.id === tpl.id} onClick={() => takeTemplate(tpl)} className={cx(moreItemClass, applied?.id === tpl.id && "text-accent")}>
                      {applied?.id === tpl.id ? <Check aria-hidden className="size-4 shrink-0" /> : <FileText aria-hidden className="size-4 shrink-0" />}
                      <span className="min-w-0 flex-1">{tpl.name}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {!mine.length && !pageTemplates.length ? <p className="px-3 py-2 text-[0.8125rem] text-text-2">{t("tpl.none")}</p> : null}
              {canSaveTemplate ? (
                <div className="space-y-1.5 border-t border-border px-2 pb-1 pt-2">
                  <label htmlFor="sheet-tpl-name" className="block px-1 text-[0.8125rem] font-semibold">
                    {t("tpl.saveTitle")}
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      id="sheet-tpl-name"
                      name="templateName"
                      value={tplName}
                      onChange={(e) => setTplName(e.target.value)}
                      onKeyDown={(e) => {
                        // Enter would submit the sheet's first button: save the template instead.
                        if (e.key === "Enter") {
                          e.preventDefault();
                          (e.currentTarget.parentElement?.querySelector("button") as HTMLButtonElement | null)?.click();
                        }
                      }}
                      placeholder={t("tpl.namePlaceholder")}
                      maxLength={120}
                      className="h-10 min-w-0 flex-1 rounded-[10px] border border-border-strong bg-surface-2 px-3 text-[0.875rem] focus:border-accent focus:outline-none focus:ring-4 focus:ring-[var(--focus)]"
                    />
                    <button name="op" value="template" disabled={tplName.trim().length < 2 || !values.plan.trim()} className={buttonClass("primary", "sm")}>
                      <Save aria-hidden className="size-4" /> {t("tpl.save")}
                    </button>
                  </div>
                  <p className="px-1 text-[0.75rem] text-text-3">{t("tpl.saveHint")}</p>
                </div>
              ) : null}
            </RibbonMenu>
            {previous ? <ToolButton label={t("copyPrevious", { date: previous.when })} onClick={copyPrevious} icon={ClipboardCopy} /> : null}
            {assist ? <ToolButton label={t("autoFill")} hint={t("autoFillHint")} help={help?.autofill} onClick={() => runAutoFill(values, false)} icon={Sparkles} /> : null}
          </RibbonGroup>
          <RibbonSep />
          <RibbonGroup label={t("ribbon.view")}>
            <ToolButton label={t("ribbon.smaller")} disabled={zi <= 0} onClick={() => setZoom(ZOOM_STEPS[Math.max(0, zi - 1)]!)} icon={AArrowDown} />
            <span className="min-w-[2.75rem] text-center text-[0.8125rem] font-semibold tabular-nums text-text-2" aria-live="polite">
              <span className="sr-only">{t("ribbon.zoom")} </span>
              {zoom}%
            </span>
            <ToolButton label={t("ribbon.bigger")} disabled={zi >= ZOOM_STEPS.length - 1} onClick={() => setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, zi + 1)]!)} icon={AArrowUp} />
          </RibbonGroup>
          {papers.length ? (
            <>
              <RibbonSep />
              <RibbonGroup label={t("ribbon.print")}>
                <RibbonMenu icon={Printer} label={t("ribbon.printMenu")} iconOnly>
                  <p className="px-3 pb-1.5 pt-1 text-[0.75rem] text-text-3">{t("paperSaves")}</p>
                  {papers.map((pp) => (
                    <button key={pp.path} name="op" value={`paper:${pp.path}`} className={moreItemClass}>
                      <Printer aria-hidden className="size-4 shrink-0" />
                      <span className="min-w-0 flex-1">{pp.name}</span>
                    </button>
                  ))}
                </RibbonMenu>
              </RibbonGroup>
            </>
          ) : null}
          <div className="ml-auto flex flex-wrap items-center gap-1.5 self-center max-sm:w-full max-sm:[&>button]:flex-1">
            <button name="op" value="draft" aria-label={t("save")} title={`${t("save")} (Ctrl+S)`} data-help={help?.save} className={buttonClass("secondary", "md", cx("relative px-3", dirty && "ring-2 ring-warning"))}>
              <Save aria-hidden className="size-[1.125rem]" />
              {dirty ? <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-surface bg-warning" /> : null}
              <span className="sm:hidden">{t("save")}</span>
            </button>
            {canFinish ? (
              <button name="op" value="finish" title={`${t("finish")} (Ctrl+Enter)`} data-help={help?.finish} className={buttonClass("primary", "md")}>
                <Check aria-hidden className="size-4" /> {t("finish")}
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {restored ? <p className="px-1 text-[0.8125rem] font-medium text-warning">{t("restored")}</p> : null}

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
            {/* An empty page offers its templates first: one click and the doctor only corrects. */}
            {!values.plan.trim() && (mine.length || pageTemplates.length) ? (
              <div className="mb-4 space-y-2.5 rounded-[14px] border border-dashed border-border-strong bg-surface-2/60 p-3 sm:p-4">
                <p className="text-[0.875rem] font-semibold text-text-2">{t("tpl.start")}</p>
                <div className="flex flex-wrap gap-2">
                  {mine.slice(0, 6).map((k) => (
                    <button key={k.dx} type="button" onClick={() => takeMine(k)} className="inline-flex min-h-10 max-w-full items-center gap-2 rounded-[10px] border border-border-strong bg-surface px-3 text-left text-[0.875rem] font-medium hover:border-accent hover:text-accent">
                      <Sparkles aria-hidden className="size-4 shrink-0 text-accent" />
                      <span className="min-w-0 truncate">{k.dx}</span>
                      <span className="shrink-0 text-[0.75rem] font-normal text-text-3">{t("tpl.uses", { count: k.uses })}</span>
                    </button>
                  ))}
                  {pageTemplates.slice(0, 6).map((tpl) => (
                    <button key={tpl.id} type="button" onClick={() => takeTemplate(tpl)} className="inline-flex min-h-10 max-w-full items-center gap-2 rounded-[10px] border border-border-strong bg-surface px-3 text-left text-[0.875rem] font-medium hover:border-accent hover:text-accent">
                      <FileText aria-hidden className="size-4 shrink-0 text-text-2" />
                      <span className="min-w-0 truncate">{tpl.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <SheetArea name="plan" label={t("layout.page")} hideLabel page zoom={zoom} value={values.plan} onChange={set} rows={12} placeholder={t("layout.pagePlaceholder")} />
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

      {/* Status line, as at the bottom of Word */}
      <p className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-1 text-[0.78125rem] text-text-3">
        <span>
          {t("ribbon.words", { count: words })}
          {/_{2,}/.test(values.plan) ? <span className="ml-3 font-medium text-accent">{t("tpl.blanksHint")}</span> : null}
        </span>
        <span role="status" className={dirty ? "font-semibold text-warning" : undefined}>
          {dirty ? `● ${t("unsaved")}` : t("keys")}
        </span>
      </p>
    </div>
  );
}

function RibbonGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="flex flex-col items-center justify-center gap-0.5 px-0.5">
      <div className="flex flex-wrap items-center gap-0.5">{children}</div>
      <span aria-hidden className="hidden text-[0.6875rem] leading-none text-text-3 xl:block">
        {label}
      </span>
    </div>
  );
}

function RibbonSep() {
  return <span aria-hidden className="mx-0.5 my-1 w-px self-stretch bg-border max-sm:hidden" />;
}

function ToolButton({ label, kbd, hint, help, icon: Icon, onClick, onMouseDown, disabled }: { label: string; kbd?: string; hint?: string; help?: string; icon: typeof FileText; onClick: () => void; onMouseDown?: (e: ReactMouseEvent) => void; disabled?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={[label, kbd ? `(${kbd})` : "", hint ? `— ${hint}` : ""].filter(Boolean).join(" ")}
      data-help={help}
      disabled={disabled}
      onMouseDown={onMouseDown}
      onClick={onClick}
      className="grid size-9 place-items-center rounded-[10px] text-text-2 transition-colors hover:bg-surface-2 hover:text-text disabled:pointer-events-none disabled:opacity-40"
    >
      <Icon aria-hidden className="size-[1.125rem]" />
    </button>
  );
}

/** A toolbar drop-down (a native <details>): closes on a click outside, Escape or a choice that leaves the page. */
function RibbonMenu({ icon: Icon, label, badge, iconOnly, children }: { icon: typeof FileText; label: string; badge?: number; iconOnly?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const el = ref.current;
      if (!el?.open) return;
      if (e instanceof globalThis.KeyboardEvent ? e.key === "Escape" : !el.contains(e.target as Node)) {
        el.open = false;
        if (e instanceof globalThis.KeyboardEvent) el.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details ref={ref} className="group/rm relative">
      <summary title={label} className="flex min-h-9 cursor-pointer list-none items-center gap-1 rounded-[10px] px-2 text-[0.875rem] font-medium text-text hover:bg-surface-2 group-open/rm:bg-accent-soft group-open/rm:text-accent [&::-webkit-details-marker]:hidden">
        <Icon aria-hidden className="size-[1.125rem] shrink-0" />
        <span className={iconOnly ? "sr-only" : undefined}>{label}</span>
        {badge ? <span className="grid h-5 min-w-5 place-items-center rounded-full bg-accent-solid px-1 text-[0.6875rem] font-bold text-on-accent">{badge}</span> : null}
        <ChevronDown aria-hidden className="size-4 shrink-0 transition-transform group-open/rm:rotate-180" />
      </summary>
      <div className="animate-drop absolute left-0 top-[calc(100%+6px)] z-40 max-h-[70vh] w-max min-w-64 max-w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-[16px] border border-border bg-surface p-1.5 shadow-pop [transform-origin:top_left]" tabIndex={-1}>
        {children}
      </div>
    </details>
  );
}

/** Types into a text box the way the keyboard does (so Ctrl+Z undoes it); falls back to setting the text. */
function typeInto(el: HTMLTextAreaElement, start: number, end: number, text: string, fallback: (v: string) => void) {
  el.focus();
  el.setSelectionRange(start, end);
  const done = text ? exec("insertText", text) : exec("delete");
  if (!done) fallback(el.value.slice(0, start) + text + el.value.slice(end));
}

function exec(cmd: "insertText" | "delete" | "undo" | "redo", text?: string): boolean {
  try {
    // Still the only way to edit a text box and keep the browser's undo history.
    return (document as unknown as { execCommand: (c: string, ui: boolean, v?: string) => boolean }).execCommand(cmd, false, text);
  } catch {
    return false;
  }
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
  zoom = 100,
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
  /** Size of the writing on the page, in per cent. */
  zoom?: number;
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
        onKeyDown={page ? (e) => jumpBlank(e) || continueList(e, (v) => onChange(name, v)) : undefined}
        style={page ? { fontSize: `${(1.0625 * zoom) / 100}rem` } : undefined}
        rows={rows}
        maxLength={10_000}
        spellCheck={false}
        placeholder={placeholder}
        className={cx(
          "block w-full resize-none overflow-hidden rounded-[10px] border text-text transition-[background-color,border-color] placeholder:text-text-3 hover:border-text-3 focus:border-accent focus:bg-surface focus:outline-none focus:ring-4 focus:ring-[var(--focus)]",
          page ? "min-h-[60vh] border-transparent bg-surface px-2 py-2 leading-[1.7] hover:border-transparent focus:border-transparent focus:ring-0 sm:px-4" : "border-border-strong bg-surface-2 px-3 py-2.5 text-[1rem] leading-[1.6]",
          strong && "font-semibold",
        )}
      />
      {hint ? <p className="mt-1 text-[0.8125rem] text-text-2">{hint}</p> : null}
    </div>
  );
}

/** Tab / Shift+Tab: to the next / previous blank (___) of a template, selected so typing replaces it. */
function jumpBlank(e: KeyboardEvent<HTMLTextAreaElement>): boolean {
  if (e.key !== "Tab" || e.ctrlKey || e.altKey || e.metaKey) return false;
  const el = e.currentTarget;
  const blanks = [...el.value.matchAll(/_{2,}/g)].map((m) => [m.index, m.index + m[0].length] as const);
  const pick = e.shiftKey ? [...blanks].reverse().find(([a]) => a < el.selectionStart) : blanks.find(([a]) => a >= el.selectionEnd);
  if (!pick) return false;
  e.preventDefault();
  el.setSelectionRange(pick[0], pick[1]);
  return true;
}

/** Enter on a numbered or bulleted line starts the next item; Enter on an empty item ends the list (as in Word). */
function continueList(e: KeyboardEvent<HTMLTextAreaElement>, fallback: (v: string) => void) {
  if (e.key !== "Enter" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || e.nativeEvent.isComposing) return;
  const el = e.currentTarget;
  const pos = el.selectionStart;
  if (pos !== el.selectionEnd) return;
  const v = el.value;
  const start = v.lastIndexOf("\n", pos - 1) + 1;
  const m = /^(\s*)(?:(\d+)([.)])|([•\-–]))\s+/.exec(v.slice(start, pos));
  if (!m) return;
  e.preventDefault();
  let end = v.indexOf("\n", pos);
  if (end < 0) end = v.length;
  if (!v.slice(start + m[0].length, end).trim()) {
    typeInto(el, start, pos, "", fallback);
    return;
  }
  const marker = m[2] ? `${m[1]}${Number(m[2]) + 1}${m[3]} ` : `${m[1]}${m[4]} `;
  typeInto(el, pos, pos, `\n${marker}`, fallback);
}

function fillEmpty<T extends Partial<Record<SheetField, string>>>(cur: SheetValues, from: T): SheetValues {
  const next = { ...cur };
  for (const f of FIELDS) {
    const v = from[f];
    if (typeof v === "string" && v.trim() && !next[f].trim()) next[f] = v;
  }
  return next;
}
