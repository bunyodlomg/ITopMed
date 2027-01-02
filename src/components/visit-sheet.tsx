"use client";

import { keepOnScreen } from "@/components/ui/more-menu";
import { AArrowDown, AArrowUp, Plus, X, CalendarClock, CalendarDays, Check, ChevronDown, ClipboardCheck, ClipboardCopy, FileText, History, LayoutList, List, ListOrdered, MessageSquareText, Pill, Printer, RotateCcw, Save, Search, Sparkles, Stethoscope, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { exec, typeInto, useLineSuggest } from "@/components/line-suggest";
import { NextPlan, type PlanOption } from "@/components/next-plan";
import { openRailTab } from "@/components/work-rail";
import type { LearnedLine } from "@/lib/line-suggest";
import { useLocale, useTranslations } from "next-intl";
import { dateInWords } from "@/lib/local-date";
import { numberPlan, planLineText } from "@/lib/plan-number";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Form, useFormResult } from "@/components/ui/form";
import { buttonClass, cx, moreItemClass } from "@/components/ui/primitives";
import type { FormState } from "@/lib/form-state";
import { appendLines, knowledgeFor, type DxKnowledge, type RxLine } from "@/lib/treatment-assist";
import { rxPaperLine, type RxPaperWords } from "@/lib/rx";
import { inScript } from "@/lib/uz-script";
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
  /** What is planned for the next visit: service ids and lab keys (comma separated), and a note. */
  nextServices: string;
  nextLabs: string;
  nextNote: string;
};

export interface SheetTemplate {
  id: string;
  name: string;
  /** Note sections of the template (complaints, history, examination, plan; assessment → dxPrimary). */
  values: Partial<Record<SheetField, string>>;
}

/** A treatment template: the diagnosis and the medicines the doctor gives for it, put on the sheet by one click. */
export interface SheetTreatment {
  id: string;
  name: string;
  values: Record<"dxPrimary" | "dxSecondary" | "dxComplication" | "plan", string>;
  lines: RxLine[];
}
const TREATMENT_FIELDS = ["dxPrimary", "dxSecondary", "dxComplication", "plan"] as const;

/** The doctor's paper around the writing, in the paper's own language (a Cyrillic blank gets Cyrillic labels). */
export interface PaperFrame {
  /** The clinic's letterhead, rendered on the server. */
  letterhead?: ReactNode;
  /** "КАРДИОЛОГ КЎРУВИ": the clinic's own paper this visit prints on. */
  title: string;
  /** "Polatov bek, 2000 y.t." */
  patient: string;
  /** "06.12.2026" */
  date: string;
  doctor: string;
  doctorPhone?: string;
  labels: Record<"patient" | "date" | "doctor" | "complaints" | "history" | "examination" | "dxPrimary" | "dxSecondary" | "dxComplication" | "plan" | "next", string>;
  /** The paper's language: what a template puts on it is written in its script. */
  locale?: string;
  /** Today's medicines as the paper prints them ("Таб. Брелор 90 мг 1 таб 2 маҳал 8:30-20:30да 3 ой."). */
  rx: string[];
}

/** Everything of the sheet kept in this browser until it is saved. */
const NEXT_FIELDS = ["nextVisitDate", "nextServices", "nextLabs", "nextNote"] as const;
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
  /** The paper around the writing: letterhead, patient, date, signature, the medicines as printed. */
  paper?: PaperFrame;
  /** Id of the tool rail's element the templates are shown in. */
  railSlot?: string;
  /** The return visit booked from this visit's date (the desk's queue that day). */
  booked?: { date: string; time: string; turn: number } | null;
  /** The doctor may put a service on today's bill (an ECG, an echo…): the toolbar opens that form in the rail. */
  canAddService?: boolean;
  /** Takes one of the doctor's own learned treatments off "My treatments" for good. */
  hideAction?: (s: FormState, fd: FormData) => Promise<FormState>;
  /** The doctor's own earlier wording, offered while they write (see useLineSuggest). */
  learned?: Partial<Record<SheetField, LearnedLine[]>>;
  /** For "next time we will do …": the clinic's services and the lab blank's tests. */
  planOptions?: { services: PlanOption[]; labs: PlanOption[] };
  /** The last visit's medicines: "Take last time's paper" brings them too. */
  previousMeds?: { lines: RxLine[]; action: (s: FormState, fd: FormData) => Promise<FormState> } | null;
  /** Today's studies still without a result: finishing asks once. */
  pendingToday?: string[];
  /** Diagnosis + medicines templates, and what writes the medicines and takes them back. */
  treatments?: { list: SheetTreatment[]; action: (s: FormState, fd: FormData) => Promise<FormState>; undoAction: (s: FormState, fd: FormData) => Promise<FormState>; allergies: string[] } | null;
}) {
  return (
    <Form id={props.formId} action={props.action} className="space-y-0">
      <SheetBody {...props} />
    </Form>
  );
}

function SheetBody({ formId, slug, encounterId, initial, templates, previous, frequent, phrases, canFinish, minNextVisit, assist, owner, papers = [], canSaveTemplate, help, paper, railSlot: railSlotId, booked, canAddService, hideAction, learned, planOptions, previousMeds, pendingToday = [], treatments }: Parameters<typeof VisitSheet>[0]) {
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
  /** The doctor has written on this sheet (the offer of last time's paper goes away). */
  const [typed, setTyped] = useState(false);
  const formRef = useRef<HTMLDivElement>(null);
  /** How many medicines the paper lists above the page (its numbered list goes on after them). */
  const rxCountRef = useRef(paper?.rx.length ?? 0);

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
      for (const f of [...FIELDS, ...NEXT_FIELDS] as const) {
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
    setTyped(true);
  };
  // Recommendations written together with the medicines (tests, diet) land in the plan, each line once.
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<string[] | { lines: string[]; meds?: number }>).detail;
      const lines = (Array.isArray(d) ? d : (d?.lines ?? [])).map((l) => l.trim()).filter(Boolean);
      // Medicines sent together with these lines are not on the paper yet: they come first.
      const medsComing = Array.isArray(d) ? 0 : (d?.meds ?? 0);
      if (!lines.length) return;
      setValues((old) => {
        const have = old.plan.split("\n").map((l) => l.trim().toLowerCase());
        const add = lines.filter((l) => !have.some((h) => h.replace(/^\d{1,2}[.)]\s*/, "") === l.toLowerCase()));
        if (!add.length) return old;
        const cur = old.plan.replace(/\s+$/, "");
        // The paper is one numbered list: the new lines go on after the medicines and the page's own items.
        const nums = [...cur.matchAll(/^\s*(\d{1,2})[.)]\s/gm)].map((m) => Number(m[1]));
        let n = nums.length ? Math.max(...nums) : rxCountRef.current + medsComing;
        const numbered = add.map((l) => (/^\d{1,2}[.)]\s/.test(l) ? l : `${++n}. ${l}`));
        const next = { ...old, plan: [cur, ...numbered].filter(Boolean).join("\n") };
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
    setValues((old) => fillEmpty(old, { ...previous, plan: numberPlan(previous.plan, rxCountRef.current) }));
    setDirty(true);
  };
  // The offer on a blank sheet for a returning patient: take last time's paper (one undo puts it back).
  const [prevTaken, setPrevTaken] = useState<SheetValues | null>(null);
  const [prevDismissed, setPrevDismissed] = useState(false);
  // Last time's paper replaces what the sheet put in by itself (the clinic's blank, the automatic
  // diagnosis): the doctor then corrects only what changed. Today's medicines keep their numbers.
  const takePrevious = () => {
    if (!previous) return;
    setPrevTaken(values);
    setValues((old) => {
      const next = { ...old };
      for (const f of FIELDS) {
        const v = f === "plan" ? numberPlan(previous.plan, rxCountRef.current) : previous[f];
        if (v.trim()) next[f] = v;
      }
      return next;
    });
    setDirty(true);
    // The medicines go through the normal prescription checks (an allergy stops them, and says so).
    if (previousMeds?.lines.length) {
      const fd = new FormData();
      fd.set("$slug", slug);
      fd.set("encounterId", encounterId);
      fd.set("lines", JSON.stringify(previousMeds.lines));
      setMedsTaken("sending");
      previousMeds.action({ nonce: 0 }, fd).then(
        (r) => setMedsTaken(r.ok ? "added" : "failed"),
        () => setMedsTaken("failed"),
      );
    }
  };
  const [medsTaken, setMedsTaken] = useState<"sending" | "added" | "failed" | null>(null);
  const undoPrevious = () => {
    if (prevTaken) setValues(prevTaken);
    setPrevTaken(null);
    setPrevDismissed(true);
  };
  // A treatment template: one click puts its diagnosis and medicines on the sheet, one undo takes both back.
  // Another one chosen after it replaces it, so two treatments never mix by a wrong click.
  const [treat, setTreat] = useState<{ tpl: SheetTreatment; before: SheetValues; put: Partial<SheetValues>; ids: string[]; others: number; state: "sending" | "added" | "allergy" | "failed" } | null>(null);
  const store = (next: SheetValues) => {
    try {
      localStorage.setItem(storeKey, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  const treatForm = () => {
    const fd = new FormData();
    fd.set("$slug", slug);
    fd.set("encounterId", encounterId);
    return fd;
  };
  /** The sheet without a template's own untouched text (what the doctor corrected stays). */
  const withoutTreat = (from: SheetValues): SheetValues => {
    if (!treat) return from;
    const out = { ...from };
    for (const f of TREATMENT_FIELDS) if (treat.put[f] !== undefined && sameText(from[f], treat.put[f])) out[f] = treat.before[f];
    return out;
  };
  const sendTreatment = async (tpl: SheetTreatment, override = false) => {
    if (!treatments || !tpl.lines.length) return setTreat((x) => x && { ...x, state: "added" });
    const fd = treatForm();
    fd.set("lines", JSON.stringify(tpl.lines));
    fd.set("skipExisting", "on");
    if (override) fd.set("allergyOverride", "on");
    setTreat((x) => x && { ...x, state: "sending" });
    try {
      const r = await treatments.action({ nonce: 0 }, fd);
      const d = r.data as { ids?: string[]; others?: number } | undefined;
      setTreat((x) => x && { ...x, state: r.ok ? "added" : r.message === "errors.allergyConflict" ? "allergy" : "failed", ids: [...x.ids, ...(d?.ids ?? [])], others: d?.others ?? 0 });
    } catch {
      setTreat((x) => x && { ...x, state: "failed" });
    }
  };
  /** Cancels the medicines the last template wrote; false when the server did not take it. */
  const takeBackMeds = async () => {
    if (!treat?.ids.length || !treatments) return true;
    const fd = treatForm();
    fd.set("ids", treat.ids.join(","));
    try {
      return Boolean((await treatments.undoAction({ nonce: 0 }, fd)).ok);
    } catch {
      return false;
    }
  };
  const takeTreatment = async (tpl: SheetTreatment) => {
    if (treat?.state === "sending" || treat?.tpl.id === tpl.id) return;
    if (treat) {
      setTreat({ ...treat, state: "sending" });
      if (!(await takeBackMeds())) return setTreat({ ...treat, state: "failed" });
    }
    const before = withoutTreat(values);
    const next = { ...before };
    const put: Partial<SheetValues> = {};
    for (const f of TREATMENT_FIELDS) {
      const v = tpl.values[f].trim();
      if (!v) continue;
      // The diagnosis is the template's; the doctor's own recommendations stay, the template's go after them.
      next[f] = f === "plan" ? numberPlan(appendLines(before.plan.split("\n").map(planLineText).join("\n"), v.split("\n").map(planLineText)), rxCountRef.current) : v;
      put[f] = next[f];
    }
    if (!layout.dx) setBlock("dx", true);
    setValues(next);
    store(next);
    setDirty(true);
    setTyped(true);
    setTreat({ tpl, before, put, ids: [], others: 0, state: "sending" });
    await sendTreatment(tpl);
  };
  const undoTreatment = async () => {
    if (!treat || treat.state === "sending") return;
    setTreat({ ...treat, state: "sending" });
    if (!(await takeBackMeds())) return setTreat({ ...treat, state: "failed" });
    setValues((old) => {
      const next = withoutTreat(old);
      store(next);
      return next;
    });
    setTreat(null);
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
  ];
  const partsOn = partGroups.flatMap((g) => g.items).filter((i) => layout[i.b] && i.b !== "page").length;

  // The paper: its labels in the paper's language, the medicines as printed (numbered first).
  const L = (k: keyof PaperFrame["labels"]) => paper?.labels[k] ?? t(k === "next" ? "nextVisit" : (k as never)).replace(/[:：]\s*$/, "");
  const rxLines = paper?.rx ?? [];
  const rxCount = rxLines.length;
  // A medicine added or cancelled: the page's list, numbered on from the medicines, follows.
  useEffect(() => {
    const prev = rxCountRef.current;
    rxCountRef.current = rxCount;
    if (prev === rxCount) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the page follows the medicines the server now lists
    setValues((old) => {
      const plan = numberPlan(old.plan, rxCount);
      return plan === old.plan ? old : { ...old, plan };
    });
  }, [rxCount]);
  // Opened (or restored from this browser): the page shows its list numbered as it prints.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the stored text, numbered like the printed paper
    setValues((old) => {
      const plan = numberPlan(old.plan, rxCountRef.current);
      return plan === old.plan ? old : { ...old, plan };
    });
  }, [restored]);
  const [railSlot, setRailSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the rail is outside this component: found once mounted
    if (railSlotId) setRailSlot(document.getElementById(railSlotId));
  }, [railSlotId]);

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
    let i = kind === "num" ? rxCount : 0;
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
        ? `${rxCount + 1}. `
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
  // Treatments the doctor just took off the list (saved on the server; gone here at once).
  const [gone, setGone] = useState<string[]>([]);
  const hideMine = (dx: string) => {
    setGone((g) => [...g, dx]);
    if (!hideAction) return;
    const fd = new FormData();
    fd.set("$slug", slug);
    fd.set("kind", "treatment");
    fd.set("key", dx);
    void hideAction({ nonce: 0 }, fd);
  };
  const mine = [...(assist?.kb ?? [])].filter((k) => (k.meds.length || k.planLines.length) && !gone.includes(k.dx)).sort((a, b) => b.uses - a.uses).slice(0, 12);
  /** What a template puts on the page, for its preview in the rail. */
  const sc = (x: string) => (paper?.locale ? inScript(paper.locale, x) : x);
  const mineLines = (k: DxKnowledge) => [...k.meds.map((m) => rxPaperLine({ ...m, durationDays: Number(m.durationDays) || null }, paperWords)), ...k.planLines].map(sc);
  const tplLines = (tpl: SheetTemplate) =>
    (tpl.values.plan ?? "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
  /** Lines added to the page, numbered on from the page's own list; the cursor lands on the first blank (___). */
  const putOnPage = (lines: string[]) => {
    const cur = values.plan.replace(/\s+$/, "");
    const nums = [...cur.matchAll(/^\s*(\d{1,2})[.)]\s/gm)].map((m) => Number(m[1]));
    let n = nums.length ? Math.max(...nums) : rxCount;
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
    putOnPage(mineLines(k));
    if (!values.dxPrimary.trim()) set("dxPrimary", k.dx);
    if (!layout.dx) setBlock("dx", true);
  };
  const takeTemplate = (tpl: SheetTemplate) => {
    applyTemplate(tpl);
    requestAnimationFrame(() => pageEl()?.focus());
  };

  // A study the patient came for has no result yet: said once, the doctor decides.
  const [asked, setAsked] = useState(false);
  const askPending = (e: ReactMouseEvent) => {
    if (!pendingToday.length || asked) return;
    e.preventDefault();
    setAsked(true);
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
      <div className="sticky top-[var(--chrome-h,4.0625rem)] z-20">
        <div role="group" aria-label={t("ribbon.title")} className="flex flex-wrap items-center gap-x-0.5 gap-y-1.5 rounded-b-[12px] bg-surface px-2.5 py-2 shadow-card">
          <RibbonGroup label={t("ribbon.edit")}>
            <ToolButton label={t("ribbon.undo")} kbd="Ctrl+Z" onMouseDown={keep} onClick={() => edit("undo")} icon={Undo2} />
            <ToolButton label={t("ribbon.numbered")} onMouseDown={keep} onClick={() => listify("num")} icon={ListOrdered} />
            <ToolButton label={t("ribbon.bullets")} onMouseDown={keep} onClick={() => listify("dot")} icon={List} />
            <ToolButton label={t("ribbon.date")} onMouseDown={keep} onClick={insertDate} icon={CalendarDays} />
          </RibbonGroup>
          <RibbonSep />
          <RibbonGroup label={t("ribbon.insert")}>
            <button type="button" onClick={() => openRailTab("templates")} title={t("tpl.menu")} className="flex min-h-9 items-center gap-1.5 rounded-[6px] px-2 text-[0.8125rem] font-medium text-text hover:bg-chip">
              <FileText aria-hidden className="size-4 shrink-0 text-text-2" />
              {t("tpl.menu")}
            </button>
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
            {previous ? <ToolButton label={t("copyPrevious", { date: previous.when })} onClick={copyPrevious} icon={ClipboardCopy} /> : null}
            {canAddService ? (
              <ToolButton
                label={t("addService.title")}
                onClick={() => {
                  openRailTab("today");
                  window.setTimeout(() => {
                    const d = document.getElementById("add-service") as HTMLDetailsElement | null;
                    if (!d) return;
                    d.open = true;
                    d.querySelector<HTMLElement>("input[type=search], input[type=text], summary")?.focus();
                  }, 60);
                }}
                icon={Stethoscope}
              />
            ) : null}
            {assist ? <ToolButton label={t("autoFill")} hint={t("autoFillHint")} help={help?.autofill} onClick={() => runAutoFill(values, false)} icon={Sparkles} /> : null}
          </RibbonGroup>
          {/* Zoom on a wide screen only: on a laptop the toolbar keeps to one row (the text size setting zooms everything). */}
          <span className="contents max-[1400px]:[&>*]:hidden">
            <RibbonSep />
          </span>
          <RibbonGroup label={t("ribbon.view")} className="max-[1400px]:hidden">
            <ToolButton label={`${t("ribbon.smaller")} (${zoom}%)`} disabled={zi <= 0} onClick={() => setZoom(ZOOM_STEPS[Math.max(0, zi - 1)]!)} icon={AArrowDown} />
            <span className="sr-only" aria-live="polite">
              {t("ribbon.zoom")} {zoom}%
            </span>
            <ToolButton label={`${t("ribbon.bigger")} (${zoom}%)`} disabled={zi >= ZOOM_STEPS.length - 1} onClick={() => setZoom(ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, zi + 1)]!)} icon={AArrowUp} />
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
            <button name="op" value="draft" aria-label={t("save")} title={`${t("save")} (Ctrl+S)`} data-help={help?.save} className={buttonClass("secondary", "sm", cx("relative px-2.5", dirty && "border-warning!"))}>
              <Save aria-hidden className="size-[1.125rem]" />
              {dirty ? <span aria-hidden className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-surface bg-warning" /> : null}
              <span className="sm:hidden">{t("save")}</span>
            </button>
            {canFinish ? (
              <button name="op" value="finish" onClick={askPending} title={`${t("finish")} (Ctrl+Enter)`} data-help={help?.finish} className={buttonClass("primary", "sm", "px-4")}>
                <Check aria-hidden className="size-4" /> {t("finish")}
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {asked && pendingToday.length ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-[10px] border border-warning bg-warning-soft px-4 py-3 text-[0.875rem]">
          <p className="min-w-0 flex-1">
            <strong className="font-semibold">{t("pending.title")}</strong> {pendingToday.join(", ")}
          </p>
          <button type="button" onClick={() => openRailTab("today")} className={buttonClass("secondary", "sm")}>
            {t("pending.open")}
          </button>
          <button name="op" value="finish" className={buttonClass("primary", "sm")}>
            {t("pending.anyway")}
          </button>
        </div>
      ) : null}

      {restored ? <p className="px-1 text-[0.8125rem] font-medium text-warning">{t("restored")}</p> : null}

      {auto ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-border bg-surface-2 px-4 py-1.5 text-[0.84375rem] text-text-2">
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

      {/* A returning patient and a blank sheet: last time's paper in one click, then only what changed is corrected. */}
      {previous && empty && !typed && !restored && !prevTaken && !prevDismissed ? (
        <div role="region" aria-label={t("prevOffer.title")} className="flex flex-wrap items-center gap-3 rounded-[12px] border border-accent/40 bg-accent-soft px-4 py-3">
          <History aria-hidden className="size-6 shrink-0 text-accent" />
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{t("prevOffer.title")}</p>
            <p className="text-[0.875rem] text-text-2">
              {t("prevOffer.text", { date: previous.when })}
              {previousMeds?.lines.length ? ` ${t("prevOffer.withMeds", { count: previousMeds.lines.length })}` : ""}
            </p>
          </div>
          <button type="button" onClick={takePrevious} className={buttonClass("primary", "md")}>
            <ClipboardCopy aria-hidden className="size-4" /> {t("prevOffer.take")}
          </button>
          <button type="button" onClick={() => setPrevDismissed(true)} className={buttonClass("ghost", "md")}>
            {t("prevOffer.blank")}
          </button>
        </div>
      ) : null}
      {prevTaken ? (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-[10px] border border-border bg-surface px-4 py-2.5 text-[0.875rem]">
          <Check aria-hidden className="size-4 shrink-0 text-success" />
          <span className="min-w-0 flex-1">
            {t("prevOffer.taken", { date: previous?.when ?? "" })}
            {medsTaken === "added" ? ` ${t("prevOffer.medsAdded")}` : null}
            {medsTaken === "failed" ? <strong className="ml-1 font-semibold text-danger">{t("prevOffer.medsFailed")}</strong> : null}
          </span>
          <button type="button" onClick={undoPrevious} className={buttonClass("ghost", "sm")}>
            <Undo2 aria-hidden className="size-4" /> {t("autoUndo")}
          </button>
          <button type="button" onClick={() => setPrevTaken(null)} aria-label={t("prevOffer.close")} className={buttonClass("ghost", "sm")}>
            <Check aria-hidden className="size-4" />
          </button>
        </div>
      ) : null}

      {treat ? (
        <div role="status" className={cx("flex flex-wrap items-center gap-2 rounded-[10px] border px-4 py-2.5 text-[0.875rem]", treat.state === "allergy" || treat.state === "failed" ? "border-danger/50 bg-danger-soft" : "border-border bg-surface")}>
          {treat.state === "added" ? <Check aria-hidden className="size-4 shrink-0 text-success" /> : null}
          <span className="min-w-0 flex-1 basis-60 break-words">
            <strong className="font-semibold">{treat.tpl.name}</strong>
            {" — "}
            {treat.state === "sending" ? t("treat.sending") : null}
            {treat.state === "added" ? t("treat.added", { count: treat.ids.length }) : null}
            {treat.state === "added" && treat.others ? <strong className="ml-1 font-semibold text-warning">{t("treat.others", { count: treat.others })}</strong> : null}
            {treat.state === "allergy" ? t("treat.allergy", { list: treatments?.allergies.join(", ") ?? "" }) : null}
            {treat.state === "failed" ? t("treat.failed") : null}
          </span>
          {treat.state === "allergy" ? (
            <button type="button" onClick={() => void sendTreatment(treat.tpl, true)} className={buttonClass("secondary", "sm")}>
              {t("treat.anyway")}
            </button>
          ) : null}
          {treat.state === "failed" ? (
            <button type="button" onClick={() => void sendTreatment(treat.tpl)} className={buttonClass("secondary", "sm")}>
              {t("treat.retry")}
            </button>
          ) : null}
          {treat.state !== "sending" ? (
            <button type="button" onClick={() => void undoTreatment()} className={buttonClass("ghost", "sm")}>
              <Undo2 aria-hidden className="size-4" /> {t("autoUndo")}
            </button>
          ) : null}
        </div>
      ) : null}

      {/* The doctor's own paper, as it prints: letterhead, patient and date, diagnosis, the numbered
          recommendations (medicines first, written his way) and his signature. What is seen is what prints. */}
      <div>
        <article
          aria-label={t("layout.page")}
          style={{ zoom: zoom / 100 }}
          className="paper mx-auto flex min-h-[min(72rem,calc(100dvh-9rem))] w-full max-w-[49rem] flex-col rounded-[6px] px-4 pb-8 pt-6 text-[0.96875rem] leading-[1.6] shadow-card sm:px-[7%] sm:pt-[5%]"
        >
          {paper?.letterhead}
          {paper?.title ? <h2 className="mt-5 text-balance text-center text-[1.125rem] font-bold uppercase tracking-[0.06em]">{paper.title}</h2> : null}
          {paper ? (
            <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-0.5">
              <p>
                <span className="font-bold">{L("patient")}:</span> {paper.patient}
              </p>
              <p className="tabular-nums">
                <span className="font-bold">{L("date")}:</span> {paper.date}
              </p>
            </div>
          ) : null}

          <div className="mt-3 space-y-1.5">
            {show.complaints ? <PaperLine name="complaints" label={L("complaints")} value={values.complaints} onChange={set} chips={phrases.complaints} onChip={addPhrase} chipsLabel={t("phrases")} placeholder={t("phComplaints")} error={err("complaints")} pool={learned?.complaints} /> : null}
            {show.history ? <PaperLine name="history" label={L("history")} value={values.history} onChange={set} placeholder={t("phHistory")} pool={learned?.history} /> : null}
            {show.examination ? <PaperLine name="examination" label={L("examination")} value={values.examination} onChange={set} chips={phrases.examination} onChip={addPhrase} chipsLabel={t("phrases")} placeholder={t("phExam")} pool={learned?.examination} /> : null}
            {show.dx ? (
              <>
                <PaperLine name="dxPrimary" label={L("dxPrimary")} value={values.dxPrimary} onChange={set} strong placeholder={t("phDx")} error={err("dxPrimary")} pool={learned?.dxPrimary} />
                {!values.dxPrimary.trim() && frequent.length ? (
                  <div className="flex flex-wrap gap-1.5 pb-1 pl-1">
                    {frequent.slice(0, 6).map((d) => (
                      <button key={d} type="button" onClick={() => addLine("dxPrimary", d)} className="max-w-full truncate rounded-[6px] border border-border bg-surface-2 px-2.5 py-1 text-left text-[0.78125rem] font-medium text-text-2 hover:border-accent hover:text-accent">
                        + {d}
                      </button>
                    ))}
                  </div>
                ) : null}
                <PaperLine name="dxSecondary" label={L("dxSecondary")} value={values.dxSecondary} onChange={set} error={err("dxSecondary")} pool={learned?.dxSecondary} />
                <PaperLine name="dxComplication" label={L("dxComplication")} value={values.dxComplication} onChange={set} error={err("dxComplication")} pool={learned?.dxComplication} />
              </>
            ) : null}
          </div>

          <section aria-labelledby="sheet-plan-title" className="relative mt-4 flex flex-1 flex-col before:absolute before:-left-3 before:bottom-0 before:top-7 before:w-0.5 before:rounded-full before:bg-accent before:opacity-0 before:transition-opacity focus-within:before:opacity-100">
            <h3 id="sheet-plan-title" className="font-bold">
              {L("plan")}:
            </h3>
            {rxLines.length ? (
              <ol aria-label={t("paperRx")} className="mt-1 space-y-0.5">
                {rxLines.map((line, i) => (
                  <li key={`${i}-${line}`} className="group/rx relative flex gap-1 rounded-[6px] py-0.5 hover:bg-accent-soft/50">
                    <span className="shrink-0 tabular-nums">{i + 1}.</span>
                    <span className="min-w-0 flex-1">{line}</span>
                    <button type="button" onClick={() => openRailTab("rx")} title={t("paperRxEdit")} aria-label={`${t("paperRxEdit")}: ${line}`} className="shrink-0 self-center rounded-[6px] px-2 text-[0.75rem] font-medium text-accent opacity-0 transition-opacity focus:opacity-100 group-hover/rx:opacity-100">
                      <Pill aria-hidden className="size-4" />
                    </button>
                  </li>
                ))}
              </ol>
            ) : null}
            {/* Leaving the page: its lines are numbered on after the medicines, as the paper prints them. */}
            <div className="contents" onBlur={() => { const plan = numberPlan(values.plan, rxCount); if (plan !== values.plan) set("plan", plan); }}>
              <SheetArea name="plan" label={t("layout.page")} hideLabel page value={values.plan} onChange={set} rows={8} placeholder={rxLines.length ? t("layout.pageMore", { n: rxLines.length + 1 }) : t("layout.pagePlaceholder")} pool={learned?.plan} />
            </div>
            {err("plan")}
          </section>

          {show.next ? (
            <div className="mt-4 space-y-1.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
                <label htmlFor="sheet-next" className="font-bold">
                  {L("next")}:
                </label>
                <input
                  id="sheet-next"
                  type="date"
                  name="nextVisitDate"
                  min={minNextVisit}
                  value={values.nextVisitDate}
                  onChange={(e) => set("nextVisitDate", e.target.value)}
                  className="h-9 rounded-[8px] border border-dashed border-border-strong bg-transparent px-2 text-[0.9375rem] text-text hover:border-text-3 focus:border-solid focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
                />
                {values.nextVisitDate ? <span className="text-[0.875rem] font-semibold text-accent">{dateInWords(values.nextVisitDate, locale)}</span> : null}
                <span className="flex flex-wrap gap-1">
                  {quick.map((q) => {
                    const on = values.nextVisitDate === inDays(q.n);
                    return (
                      <button
                        key={q.n}
                        type="button"
                        aria-pressed={on}
                        onClick={() => set("nextVisitDate", on ? "" : inDays(q.n))}
                        className={cx("h-8 rounded-[8px] border px-2.5 text-[0.78125rem] font-medium", on ? "border-accent bg-accent-soft text-accent" : "border-border bg-surface-2 text-text-2 hover:border-accent hover:text-accent")}
                      >
                        {q.label}
                      </button>
                    );
                  })}
                </span>
              </div>
              {values.nextVisitDate ? (
                <p role="status" className={cx("flex items-center gap-1.5 text-[0.8125rem] print:hidden", booked?.date === values.nextVisitDate ? "font-semibold text-success" : "text-text-2")}>
                  <CalendarClock aria-hidden className="size-4 shrink-0" />
                  {booked?.date === values.nextVisitDate ? t("returnBooked", { date: dateInWords(booked.date, locale), time: booked.time, turn: booked.turn }) : t("returnWillBook")}
                </p>
              ) : null}
              {err("nextVisitDate")}
              {planOptions && (values.nextVisitDate || values.nextServices || values.nextLabs || values.nextNote) ? <NextPlan services={planOptions.services} labs={planOptions.labs} value={values} onChange={set} /> : planOptions ? <NoPlan /> : null}
            </div>
          ) : null}

          {paper ? (
            <footer className="mt-8 flex flex-wrap items-end justify-between gap-x-6 gap-y-1 pt-2">
              <p>
                <span className="font-bold">{L("doctor")}:</span> {paper.doctor}
                {paper.doctorPhone ? <span className="text-text-2"> · {paper.doctorPhone}</span> : null}
              </p>
              <span aria-hidden className="mb-1 inline-block w-40 border-b border-text-3" />
            </footer>
          ) : null}
        </article>
      </div>
      {/* Parts switched off keep their text: it is saved (and printed) as it was. */}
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
      {/* The plan for the next visit is only touched when its fields were on the sheet. */}
      {planOptions && show.next ? <input type="hidden" name="nextPlan" value="1" /> : null}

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

      {/* The templates live in the tool rail beside the paper. */}
      {railSlot
        ? createPortal(
            <TemplatesPanel
              treatments={(treatments?.list ?? []).map((x) => ({
                key: x.id,
                title: x.name,
                dx: x.values.dxPrimary.trim() === x.name.trim() ? "" : x.values.dxPrimary.split("\n")[0]!.trim(),
                lines: [...x.lines.map((l) => rxPaperLine({ ...l, durationDays: Number(l.durationDays) || null }, paperWords)), ...x.values.plan.split("\n").map((l) => l.trim()).filter(Boolean)].map(sc),
                on: treat?.tpl.id === x.id,
              }))}
              onTreatment={(key) => {
                const x = treatments?.list.find((y) => y.id === key);
                if (x) void takeTreatment(x);
              }}
              treatmentBusy={treat?.state === "sending"}
              manageHref={canSaveTemplate ? `/c/${slug}/templates` : undefined}
              suggestedName={values.dxPrimary.split("\n")[0]!.trim().slice(0, 120)}
              mine={mine.map((k) => ({ key: k.dx, title: k.dx, uses: k.uses, lines: mineLines(k) }))}
              clinic={pageTemplates.map((tpl) => ({ key: tpl.id, title: tpl.name, lines: tplLines(tpl), on: applied?.id === tpl.id && tplLines(tpl).length > 0 && values.plan.includes(tplLines(tpl)[0]!) }))}
              blocks={(t.raw("blocks.items") as { label: string; line: string }[]).map((b) => ({ label: b.label, line: sc(b.line) }))}
              onBlock={(line) => putOnPage([line])}
              onHideMine={hideAction ? hideMine : undefined}
              onMine={(key) => {
                const k = mine.find((x) => x.dx === key);
                if (k) takeMine(k);
              }}
              onClinic={(key) => {
                const tpl = pageTemplates.find((x) => x.id === key);
                if (tpl) takeTemplate(tpl);
              }}
              formId={formId}
              canSave={Boolean(canSaveTemplate)}
              pageHasText={Boolean(values.plan.trim() || values.dxPrimary.trim() || rxCount)}
            />,
            railSlot,
          )
        : null}
    </div>
  );
}

/** Nothing planned for the next visit. */
function NoPlan() {
  return (["nextServices", "nextLabs", "nextNote"] as const).map((n) => <input key={n} type="hidden" name={n} value="" />);
}

function RibbonGroup({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="group" aria-label={label} className={cx(className, "flex flex-wrap items-center gap-0.5")}>
      {children}
    </div>
  );
}

function RibbonSep() {
  return <span aria-hidden className="mx-1.5 h-5 w-px bg-border max-sm:hidden" />;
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
      className="grid size-9 place-items-center rounded-[6px] text-text-2 transition-colors hover:bg-chip hover:text-text disabled:pointer-events-none disabled:opacity-40"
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
    <details
      ref={ref}
      className="group/rm relative"
      onToggle={(e) => {
        // Near the right edge (the print menu, a phone): the menu moves inside the screen.
        if (e.currentTarget.open) keepOnScreen(e.currentTarget.lastElementChild as HTMLElement | null);
      }}
    >
      <summary title={label} className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-[6px] px-2 text-[0.8125rem] font-medium text-text hover:bg-chip group-open/rm:bg-accent-soft group-open/rm:text-accent [&::-webkit-details-marker]:hidden">
        <Icon aria-hidden className="size-[1.125rem] shrink-0" />
        <span className={iconOnly ? "sr-only" : undefined}>{label}</span>
        {badge ? <span className="grid h-5 min-w-5 place-items-center rounded-full bg-accent-solid px-1 text-[0.6875rem] font-bold text-on-accent">{badge}</span> : null}
        <ChevronDown aria-hidden className="size-4 shrink-0 transition-transform group-open/rm:rotate-180" />
      </summary>
      <div className="animate-drop absolute left-0 top-[calc(100%+6px)] z-40 max-h-[70vh] w-max min-w-64 max-w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-[10px] bg-surface p-1.5 shadow-pop [transform-origin:top_left]" tabIndex={-1}>
        {children}
      </div>
    </details>
  );
}

/**
 * One line of the doctor's paper: the bold label ("Ташхис:") and the writing after it on a
 * dotted line, as on his printed blank. Grows with the text; quick phrases one click away.
 */
function PaperLine({
  name,
  label,
  value,
  onChange,
  strong,
  placeholder,
  chips,
  onChip,
  chipsLabel,
  error,
  pool,
}: {
  name: SheetField;
  label: string;
  value: string;
  onChange: (f: SheetField, v: string) => void;
  strong?: boolean;
  placeholder?: string;
  chips?: string[];
  onChip?: (f: SheetField, p: string) => void;
  chipsLabel?: string;
  error?: ReactNode;
  pool?: LearnedLine[];
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const suggest = useLineSuggest({ el: ref, pool, label, onText: (v) => onChange(name, v) });
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  const id = `sheet-${name}`;
  return (
    <div>
      <div className="flex items-start gap-2">
        <label htmlFor={id} className="shrink-0 pt-[0.1875rem] font-bold">
          {label}:
        </label>
        <div className="relative min-w-0 flex-1">
        <textarea
          ref={ref}
          id={id}
          name={name}
          value={value}
          rows={1}
          maxLength={10_000}
          spellCheck={false}
          placeholder={placeholder}
          onChange={(e) => {
            onChange(name, e.target.value);
            suggest.onTyped();
          }}
          onKeyDown={suggest.onKeyDown}
          onBlur={suggest.onBlur}
          {...suggest.aria}
          className={cx(
            "block w-full resize-none overflow-hidden rounded-none border-0 border-b border-dashed border-border-strong bg-transparent px-1 py-[0.1875rem] leading-[1.6] text-text transition-colors placeholder:font-normal placeholder:text-text-3 hover:border-text-3 focus:border-solid focus:border-brand-ink focus:bg-accent-soft/30 focus:outline-none",
            strong && "font-semibold",
          )}
        />
        {suggest.list}
        </div>
        {chips?.length && onChip ? (
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls={`${id}-chips`} title={chipsLabel} className={cx("grid size-8 shrink-0 place-items-center rounded-[8px] text-text-3 hover:bg-accent-soft hover:text-accent", open && "bg-accent-soft text-accent")}>
            <Sparkles aria-hidden className="size-4" />
            <span className="sr-only">{chipsLabel}</span>
          </button>
        ) : null}
      </div>
      {open && chips && onChip ? (
        <div id={`${id}-chips`} className="mt-1.5 flex flex-wrap gap-1.5 pl-1">
          {chips.map((p) => (
            <button key={p} type="button" onClick={() => onChip(name, p)} className="rounded-[6px] border border-border bg-surface-2 px-2.5 py-1 text-[0.78125rem] text-text-2 hover:border-accent hover:text-accent">
              + {p}
            </button>
          ))}
        </div>
      ) : null}
      {error}
    </div>
  );
}

interface TemplateCard {
  key: string;
  title: string;
  lines: string[];
  uses?: number;
  on?: boolean;
  /** Treatment templates: the diagnosis, when the name does not already say it. */
  dx?: string;
}

/**
 * The rail's templates, kept as plain as a paper folder: one line saying what a click does, a search,
 * this doctor's own treatments (learned from the visits they signed), the clinic's blanks, then single
 * lines to add; "save the page as a template" folds away in the tab's foot. Long lists show the first few
 * until asked. The save field belongs to the sheet's form through `form=`.
 */
const TPL_FIRST = 5;
function TemplatesPanel({ treatments, onTreatment, treatmentBusy, manageHref, suggestedName, blocks, onBlock, mine, clinic, onMine, onHideMine, onClinic, formId, canSave, pageHasText }: { treatments: TemplateCard[]; onTreatment: (key: string) => void; treatmentBusy?: boolean; manageHref?: string; suggestedName: string; blocks: { label: string; line: string }[]; onBlock: (line: string) => void; mine: TemplateCard[]; clinic: TemplateCard[]; onMine: (key: string) => void; onHideMine?: (key: string) => void; onClinic: (key: string) => void; formId?: string; canSave: boolean; pageHasText: boolean }) {
  const t = useTranslations("visitSheet");
  const [q, setQ] = useState("");
  const router = useRouter();
  const awaited = useRef(false);
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== "visible" || !awaited.current) return;
      awaited.current = false;
      router.refresh();
    };
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [router]);
  const [typedName, setName] = useState<string | null>(null);
  // The diagnosis names the template until the doctor writes another name.
  const name = typedName ?? suggestedName;
  const [all, setAll] = useState({ mine: false, clinic: false });
  const s = q.trim().toLocaleLowerCase();
  const match = (c: TemplateCard) => !s || c.title.toLocaleLowerCase().includes(s) || Boolean(c.dx?.toLocaleLowerCase().includes(s)) || c.lines.some((l) => l.toLocaleLowerCase().includes(s));
  const b = blocks.filter((x) => !s || `${x.label} ${x.line}`.toLocaleLowerCase().includes(s));
  const tr = treatments.filter(match);
  const m = mine.filter(match);
  const c = clinic.filter(match);
  const heading = (id: string, text: string, count: number) => (
    <h3 id={id} className="flex items-baseline gap-2 text-[0.875rem] font-semibold">
      {text}
      <span className="text-[0.8125rem] font-normal tabular-nums text-text-3">{count}</span>
    </h3>
  );
  const removable = (kind: "mine" | "clinic") => kind === "mine" && Boolean(onHideMine);
  const card = (x: TemplateCard, kind: "mine" | "clinic") => (
    <li key={x.key} className="group/card relative">
      <button
        type="button"
        onClick={() => (kind === "mine" ? onMine(x.key) : onClinic(x.key))}
        aria-pressed={kind === "clinic" ? Boolean(x.on) : undefined}
        className={cx(
          "block w-full rounded-[8px] border bg-surface px-3 py-2.5 text-left transition-colors hover:border-brand-ink hover:bg-surface-2",
          x.on ? "border-accent bg-accent-soft" : "border-border",
        )}
      >
        <span className={cx("flex items-start gap-2", removable(kind) && "pr-7")}>
          <span className="line-clamp-2 min-w-0 flex-1 text-[0.875rem] font-semibold leading-snug">{x.title}</span>
          {x.on ? <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" /> : null}
          {x.uses ? <span className="mt-0.5 shrink-0 text-[0.75rem] tabular-nums text-text-3">{t("tpl.uses", { count: x.uses })}</span> : null}
        </span>
        {x.lines.length ? (
          <span className="mt-1 block text-[0.8125rem] leading-snug text-text-2">
            {x.lines.slice(0, 2).map((l, i) => (
              <span key={i} className="block truncate">
                {l}
              </span>
            ))}
            {x.lines.length > 2 ? <span className="block text-text-3">{t("tpl.more", { count: x.lines.length - 2 })}</span> : null}
          </span>
        ) : null}
      </button>
      {removable(kind) ? (
        // Shown under the pointer (always on a touch screen, and when reached with Tab).
        <button
          type="button"
          onClick={() => onHideMine!(x.key)}
          aria-label={t("tpl.hide", { name: x.title })}
          title={t("tpl.hideHint")}
          className="absolute right-1.5 top-1.5 grid size-8 place-items-center rounded-[8px] text-text-3 opacity-0 transition-[opacity,background-color,color] hover:bg-danger-soft hover:text-danger focus-visible:opacity-100 group-hover/card:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <X aria-hidden className="size-4" />
        </button>
      ) : null}
    </li>
  );
  const list = (items: TemplateCard[], kind: "mine" | "clinic") => {
    const open = all[kind] || Boolean(s);
    return (
      <>
        <ul className="space-y-2">{(open ? items : items.slice(0, TPL_FIRST)).map((x) => card(x, kind))}</ul>
        {!open && items.length > TPL_FIRST ? (
          <button type="button" onClick={() => setAll((v) => ({ ...v, [kind]: true }))} className="flex min-h-10 w-full items-center justify-center gap-1.5 rounded-[8px] text-[0.875rem] font-medium text-accent hover:bg-accent-soft">
            <ChevronDown aria-hidden className="size-4" /> {t("tpl.showAll", { count: items.length })}
          </button>
        ) : null}
      </>
    );
  };
  // "Save as a template" stands in the tab's fixed foot, like the buttons of the tests tab.
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the rail's foot exists only in the browser
    setFoot(document.getElementById("rail-foot-templates"));
  }, []);
  const save = (
      <details className="group rounded-[8px] border border-border-strong bg-surface">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-[0.875rem] font-medium text-text-2 hover:text-text [&::-webkit-details-marker]:hidden">
          <Save aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">{t("tpl.saveTitle")}</span>
          <ChevronDown aria-hidden className="size-4 shrink-0 transition-transform group-open:rotate-180" />
        </summary>
        <div className="space-y-1.5 border-t border-border p-3">
          <label htmlFor="sheet-tpl-name" className="sr-only">
            {t("tpl.saveTitle")}
          </label>
          <div className="flex gap-1.5">
            <input
              id="sheet-tpl-name"
              form={formId}
              name="templateName"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  (e.currentTarget.parentElement?.querySelector("button") as HTMLButtonElement | null)?.click();
                }
              }}
              placeholder={t("tpl.namePlaceholder")}
              maxLength={120}
              className="h-10 min-w-0 flex-1 rounded-[8px] border border-border-strong bg-surface px-3 text-[0.875rem] focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]"
            />
            <button form={formId} name="op" value="template" disabled={name.trim().length < 2 || !pageHasText} className={buttonClass("primary", "sm")}>
              {t("tpl.save")}
            </button>
          </div>
          <p className="text-[0.75rem] text-text-3">{t("tpl.saveHint")}</p>
        </div>
      </details>
  );
  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <p className="text-[0.8125rem] text-text-2">{t("tpl.intro")}</p>
        {treatments.length + mine.length + clinic.length > 4 ? (
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-3" />
            <label htmlFor="rail-tpl-search" className="sr-only">
              {t("tpl.search")}
            </label>
            <input id="rail-tpl-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("tpl.search")} className="h-10 w-full rounded-[8px] border border-border-strong bg-surface-2 pl-9 pr-3 text-[0.9375rem] focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]" />
          </div>
        ) : null}
      </div>
      {/* First: the doctor's daily ones. All of them, no "show more": the click is what saves the time. */}
      {tr.length || (canSave && !s) ? (
        <section aria-labelledby="rail-tpl-treat" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            {heading("rail-tpl-treat", t("treat.title"), tr.length)}
            {manageHref ? (
              <a href={manageHref} target="_blank" rel="noopener" onClick={() => (awaited.current = true)} className="rounded-[6px] px-1.5 py-1 text-[0.8125rem] font-medium text-accent hover:bg-accent-soft">
                {t("treat.manage")}
              </a>
            ) : null}
          </div>
          {manageHref && !s ? (
            // In a tab of its own: the patient's sheet stays as it is, and brings the new template on return.
            <a href={`${manageHref}/new?kind=PRESCRIPTION`} target="_blank" rel="noopener" onClick={() => (awaited.current = true)} className={buttonClass("secondary", "md", "w-full border-accent! text-accent!")}>
              <Plus aria-hidden className="size-4" /> {t("treat.new")}
            </a>
          ) : null}
          {tr.length ? (
            <ul className="space-y-2">
              {tr.map((x) => (
                <li key={x.key}>
                  <button
                    type="button"
                    disabled={treatmentBusy}
                    aria-pressed={Boolean(x.on)}
                    onClick={() => onTreatment(x.key)}
                    className={cx("block w-full rounded-[8px] border px-3 py-2.5 text-left transition-colors hover:border-brand-ink disabled:cursor-progress", x.on ? "border-accent bg-accent-soft" : "border-border-strong bg-surface hover:bg-surface-2")}
                  >
                    <span className="flex items-start gap-2">
                      <span className="min-w-0 flex-1 break-words text-[0.9375rem] font-semibold leading-snug">{x.title}</span>
                      {x.on ? <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" /> : null}
                    </span>
                    {x.dx ? <span className="mt-0.5 block break-words text-[0.8125rem] leading-snug">{x.dx}</span> : null}
                    <span className="mt-1 block text-[0.8125rem] leading-snug text-text-2">
                      {x.lines.slice(0, 3).map((l, i) => (
                        <span key={i} className="block truncate">
                          {i + 1}. {l}
                        </span>
                      ))}
                      {x.lines.length > 3 ? <span className="block text-text-3">{t("tpl.more", { count: x.lines.length - 3 })}</span> : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-[8px] border border-dashed border-border-strong p-3 text-[0.8125rem] text-text-2">{t("treat.none")}</p>
          )}
        </section>
      ) : null}
      {m.length ? (
        <section aria-labelledby="rail-tpl-mine" className="space-y-2">
          {heading("rail-tpl-mine", t("tpl.mine"), m.length)}
          {list(m, "mine")}
        </section>
      ) : null}
      {c.length ? (
        <section aria-labelledby="rail-tpl-clinic" className="space-y-2">
          {heading("rail-tpl-clinic", t("tpl.clinic"), c.length)}
          {list(c, "clinic")}
        </section>
      ) : null}
      {b.length ? (
        <section aria-labelledby="rail-tpl-blocks" className="space-y-2">
          <div>
            <h3 id="rail-tpl-blocks" className="text-[0.875rem] font-semibold">
              {t("blocks.title")}
            </h3>
            <p className="text-[0.8125rem] text-text-3">{t("blocks.hint")}</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {b.map((x) => (
              <button
                key={x.label}
                type="button"
                onClick={() => onBlock(x.line)}
                title={x.line}
                className="inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-[8px] border border-border-strong bg-surface-2 px-2.5 text-[0.8125rem] font-medium transition-colors hover:border-brand-ink hover:bg-surface"
              >
                <Plus aria-hidden className="size-3.5 shrink-0 text-text-2" />
                <span className="min-w-0 truncate">{x.label}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}
      {!tr.length && !m.length && !c.length && !b.length ? <p className="rounded-[10px] border border-dashed border-border-strong p-4 text-[0.875rem] text-text-2">{q ? t("tpl.noMatch") : t("tpl.none")}</p> : null}
      {canSave && foot ? createPortal(save, foot) : null}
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
  chipsHelp,
  placeholder,
  hideLabel,
  page,
  pool,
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
  pool?: LearnedLine[];
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const suggest = useLineSuggest({ el: ref, pool, label, min: 2, onText: (v) => onChange(name, v) });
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
            <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} data-help={chipsHelp} className="ml-auto min-h-10 rounded-[8px] px-2 text-[0.8125rem] font-medium text-accent hover:bg-accent-soft hover:underline">
              {chipsLabel}
            </button>
          ) : null}
        </div>
      )}
      {open && chips && onChip ? (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {chips.map((p) => (
            <button key={p} type="button" onClick={() => onChip(name, p)} className="rounded-[8px] border border-border-strong bg-surface-2 px-3 py-1.5 text-[0.8125rem] text-text hover:border-accent hover:text-accent">
              + {p}
            </button>
          ))}
        </div>
      ) : null}
      <div className="relative">
      <textarea
        ref={ref}
        id={id}
        name={name}
        value={value}
        onChange={(e) => {
          onChange(name, e.target.value);
          suggest.onTyped();
        }}
        onBlur={suggest.onBlur}
        {...suggest.aria}
        onKeyDown={page ? (e) => suggest.onKeyDown(e) || jumpBlank(e) || continueList(e, (v) => onChange(name, v)) : undefined}
        rows={rows}
        maxLength={10_000}
        spellCheck={false}
        placeholder={placeholder}
        className={cx(
          "block w-full resize-none overflow-hidden rounded-[8px] border text-text transition-[background-color,border-color] placeholder:text-text-3 hover:border-text-3 focus:border-brand-ink focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]",
          page ? "min-h-[14rem] rounded-[6px] border-transparent bg-transparent px-0 py-1 leading-[1.6] hover:!border-transparent focus:!border-transparent focus:!bg-transparent focus:!ring-0 focus-visible:!outline-none" : "border-border-strong bg-surface-2 px-3 py-2.5 text-[1rem] leading-[1.6]",
          strong && "font-semibold",
        )}
      />
      {suggest.list}
      </div>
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

/** The same recommendations or diagnosis, whatever numbers the page has given the lines. */
function sameText(a: string, b: string | undefined): boolean {
  const bare = (x: string) => x.split("\n").map(planLineText).filter(Boolean).join("\n");
  return bare(a) === bare(b ?? "");
}

function fillEmpty<T extends Partial<Record<SheetField, string>>>(cur: SheetValues, from: T): SheetValues {
  const next = { ...cur };
  for (const f of FIELDS) {
    const v = from[f];
    if (typeof v === "string" && v.trim() && !next[f].trim()) next[f] = v;
  }
  return next;
}
