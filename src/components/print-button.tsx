"use client";

import { Check, PencilLine, Printer, Settings2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";

import { agentConnected, pageSnapshot, printErrorKey, sendToAgent, withDetail, type PrintResult } from "@/lib/print-agent";
import { buttonClass } from "./ui/primitives";

const noSubscribe = () => () => {};

// What happened to the last paper sent to "ITop Med Printer"; shown by the page's print button.
type PrintState = null | "sending" | PrintResult;
let printState: PrintState = null;
const listeners = new Set<() => void>();
function setPrintState(s: PrintState) {
  printState = s;
  listeners.forEach((l) => l());
}
function usePrintState(): PrintState {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => printState,
    () => null,
  );
}

/**
 * Prints the page: through "ITop Med Printer" when this computer is connected to it, otherwise with the
 * browser's print window. If the program is not running, or this
 * Windows cannot prepare A4 papers for it, the browser's window opens instead. Once a
 * paper was handed over, it is never printed a second time by itself: the user decides.
 */
async function printPage(): Promise<void> {
  if (printState === "sending") return;
  if (!agentConnected()) {
    window.print();
    return;
  }
  setPrintState("sending");
  let result: PrintResult;
  try {
    const { kind, html } = await pageSnapshot();
    result = await sendToAgent(kind, html);
  } catch {
    result = { ok: false, error: "unreachable" };
  }
  setPrintState(result);
  // Nothing was printed in these two cases, so the browser's window can take over.
  if (!result.ok && (result.error === "unreachable" || result.error === "no_pdf")) window.print();
}

/**
 * Print button. `editable`: a medical paper the doctor may adjust before printing
 * (a word, a line, a whole paragraph) right on the page; the change is for this
 * printout only and is not saved in the record. Never for money papers (receipts).
 */
export function PrintButton({ label, editable }: { label: string; editable?: boolean }) {
  const t = useTranslations("papers");
  const tp = useTranslations("printers");
  const state = usePrintState();
  const clinic = /^\/c\/[^/]+/.exec(usePathname() ?? "")?.[0];
  const [editing, setEditing] = useState(false);
  useEffect(() => () => setPrintState(null), []);
  useEffect(() => {
    const paper = document.querySelector<HTMLElement>("article.paper");
    if (!paper || !editable) return;
    paper.contentEditable = editing ? "true" : "false";
    paper.spellcheck = false;
    paper.classList.toggle("paper-editing", editing);
    if (!editing) return;
    paper.focus();
    // The blanks the paper left ("___"): Tab selects the next one (Shift+Tab the one before), so the
    // doctor types straight into it; the first is selected on opening.
    const blanks = () => {
      const found: Range[] = [];
      const walk = document.createTreeWalker(paper, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        for (const m of (n.textContent ?? "").matchAll(/_{3,}|…{2,}|\.{4,}/g)) {
          const r = document.createRange();
          r.setStart(n, m.index!);
          r.setEnd(n, m.index! + m[0].length);
          found.push(r);
        }
      }
      return found;
    };
    const go = (back: boolean) => {
      const all = blanks();
      if (!all.length) return false;
      const sel = window.getSelection();
      const here = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
      const after = (r: Range) => !here || r.compareBoundaryPoints(Range.START_TO_END, here) > 0;
      const before = (r: Range) => !here || r.compareBoundaryPoints(Range.END_TO_START, here) < 0;
      const pick = back ? [...all].reverse().find(before) ?? all.at(-1)! : all.find((r) => after(r) && !(here && r.compareBoundaryPoints(Range.START_TO_START, here) === 0)) ?? all[0]!;
      sel?.removeAllRanges();
      sel?.addRange(pick);
      (pick.startContainer.parentElement ?? paper).scrollIntoView({ block: "nearest" });
      return true;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Tab" && go(e.shiftKey)) e.preventDefault();
    };
    paper.addEventListener("keydown", onKey);
    go(false);
    return () => paper.removeEventListener("keydown", onKey);
  }, [editing, editable]);
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      {editable ? (
        <>
          {editing ? <span className="order-last w-full text-right text-[0.8125rem] text-text-2">{t("editHint")}</span> : null}
          <button type="button" onClick={() => setEditing((e) => !e)} aria-pressed={editing} className={buttonClass(editing ? "primary" : "secondary")}>
            {editing ? <Check aria-hidden className="size-4" /> : <PencilLine aria-hidden className="size-4" />}
            {editing ? t("editDone") : t("edit")}
          </button>
        </>
      ) : null}
      {clinic ? (
        <Link href={`${clinic}/printers`} aria-label={tp("open")} title={tp("open")} className={buttonClass("ghost")}>
          <Settings2 aria-hidden className="size-4" />
        </Link>
      ) : null}
      <button type="button" disabled={state === "sending"} onClick={() => void printPage()} className={buttonClass(editing ? "secondary" : "primary")}>
        <Printer aria-hidden className="size-4" />
        {state === "sending" ? tp("sending") : label}
      </button>
      <span role="status" className="contents">
        {state && state !== "sending" ? (
          <span className={`order-last flex w-full flex-wrap items-center justify-end gap-2 text-right text-[0.8125rem] ${state.ok ? (state.offline ? "text-warning" : "text-success") : "text-danger"}`}>
            <span>{state.ok ? tp(state.offline ? "sentOffline" : "sent", { printer: state.printer }) : withDetail(tp(printErrorKey(state.error)), state.detail)}</span>
            {state.ok ? null : (
              <button type="button" onClick={() => window.print()} className={buttonClass("secondary", "sm")}>
                {tp("browserPrint")}
              </button>
            )}
          </span>
        ) : null}
      </span>
    </span>
  );
}

/** Opens the print dialog once the page is shown, when the link asked for it (?print=1). */
export function AutoPrint() {
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("print") !== "1") return;
    const id = window.setTimeout(() => void printPage(), 350);
    return () => window.clearTimeout(id);
  }, []);
  return null;
}

/**
 * The paper's own page-margin box keeps the browser's header and footer (date, tab title, web address)
 * off the sheet, but only browsers that print page-margin boxes (Chrome / Edge 131 and later) honour it.
 * Elsewhere the page says how to switch them off once in the print dialog. Screen only.
 */
export function HeaderFooterHint() {
  const t = useTranslations("papers");
  const show = useSyncExternalStore(
    noSubscribe,
    () => {
      const chromium = /(?:Chrome|Chromium|Edg)\/(\d+)/.exec(navigator.userAgent);
      return !chromium || Number(chromium[1]) < 131;
    },
    () => false,
  );
  if (!show) return null;
  return (
    <p role="note" className="mx-auto max-w-2xl rounded-[8px] bg-warning-soft px-3 py-2 text-[0.8125rem] text-text print:hidden">
      {t("headerFooter")}
    </p>
  );
}

/** A4 with the paper's margins (11 mm top, 12 mm bottom, 13 mm sides): the space the text has. */
const PAGE_W_MM = 184;
const PAGE_H_MM = 272;
/** The smallest the text may get to keep a paper on one sheet (0.875rem × 0.8 ≈ 8.4 pt: still easy to read). */
const MIN_FIT = 0.8;
const PX_PER_MM = 96 / 25.4;

/**
 * How tall the paper is (mm, before scaling) when printed at each of these scales, measured on a hidden
 * copy laid out like the printout: printed smaller, a line holds more, so the paper is shorter than at full size.
 */
function printedHeights(paper: HTMLElement, scales: number[]): number[] {
  return onPrintedCopy(paper, (copy) =>
    scales.map((s) => {
      copy.style.width = `${PAGE_W_MM / s}mm`;
      return copy.getBoundingClientRect().height / PX_PER_MM;
    }),
  );
}
/** Full size first, then smaller in small steps down to the limit. */
const SCALES = [1, 0.97, 0.94, 0.91, 0.88, 0.85, 0.82, MIN_FIT];
/**
 * The doctor's "one sheet" choice (data-one-sheet on the paper): a long paper keeps getting smaller,
 * down to 0.6 (about 7 pt), so it still goes on one sheet; only a paper longer than that takes two.
 */
const ONE_SHEET_SCALES = [...SCALES, 0.77, 0.74, 0.71, 0.68, 0.65, 0.62, 0.6];

/** What one side of the sheet may hold (mm): the room left after the page number line. */
const SIDE_MM = PAGE_H_MM - 4;

/**
 * Where the front side of the sheet ends (mm from the paper's top, before the print scale `fit`):
 * after the last line, row, heading or picture that still fits whole, so the back starts with the next.
 */
function frontSideEnd(paper: HTMLElement, fit: number): number {
  const room = SIDE_MM / fit;
  return onPrintedCopy(paper, (copy) => {
    copy.style.width = `${PAGE_W_MM / fit}mm`;
    const top = copy.getBoundingClientRect().top;
    let cut = 0;
    copy.querySelectorAll("p, li, tr, h1, h2, h3, img, svg, hr, header, table, figure").forEach((el) => {
      const r = el.getBoundingClientRect();
      if (!r.height) return;
      const bottom = (r.bottom - top) / PX_PER_MM;
      if (bottom <= room && bottom > cut) cut = bottom;
    });
    return cut || room;
  });
}

let printCss: string | null = null;
/** The `print:` utilities as plain rules, so the measured copy has the paper's own (closer) spacing. */
function printUtilities(): string {
  if (printCss !== null) return printCss;
  const out: string[] = [];
  const walk = (rules: CSSRuleList, printing: boolean, outer: string) => {
    for (const r of rules) {
      if (r instanceof CSSMediaRule) {
        if (printing || r.conditionText === "print") walk(r.cssRules, true, outer);
      } else if (r instanceof CSSStyleRule) {
        if (printing && r.selectorText.includes("print\\:")) out.push(r.cssText);
        else if (r.selectorText.includes("print\\:")) walk(r.cssRules, printing, r.selectorText);
      } else if ("cssRules" in r) walk((r as CSSGroupingRule).cssRules, printing, outer);
      // Declarations written straight inside a nested "@media print".
      else if (printing && outer) out.push(`${outer}{${r.cssText}}`);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      walk(sheet.cssRules, false, "");
    } catch {
      // A style sheet of a browser extension: not readable, not ours.
    }
  }
  return (printCss = out.join("\n"));
}

/** Runs `measure` on a hidden copy of the paper laid out as it prints (A4 text width, print type size). */
function onPrintedCopy<T>(paper: HTMLElement, measure: (copy: HTMLElement) => T): T {
  const root = document.documentElement;
  const before = root.style.fontSize;
  root.style.fontSize = "100%"; // printing ignores the text-size setting
  const copy = paper.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('details, aside, [class*="print:hidden"]').forEach((n) => n.remove());
  const cls = paper.className;
  const size = /print:text-\[([\d.]+)rem\]/.exec(cls)?.[1];
  const leading = /print:leading-\[([\d.]+)\]/.exec(cls)?.[1];
  Object.assign(copy.style, {
    position: "absolute",
    left: "-20000px",
    top: "0",
    width: `${PAGE_W_MM}mm`,
    padding: "0",
    border: "0",
    zoom: "1",
    visibility: "hidden",
    ...(size ? { fontSize: `${size}rem` } : {}),
    ...(leading ? { lineHeight: leading } : {}),
  });
  copy.removeAttribute("id");
  // The gap between the paper's blocks as printed (print:space-y-N), not the roomier one on screen.
  const gap = /print:space-y-([\d.]+)/.exec(cls)?.[1];
  if (gap) {
    const kids = [...copy.children] as HTMLElement[];
    kids.forEach((k, i) => {
      k.style.marginBlockStart = "0";
      k.style.marginBlockEnd = i < kids.length - 1 ? `${Number(gap) * 0.25}rem` : "0";
    });
  }
  const style = document.createElement("style");
  style.textContent = printUtilities();
  document.head.appendChild(style);
  document.body.appendChild(copy);
  try {
    return measure(copy);
  } finally {
    copy.remove();
    style.remove();
    root.style.fontSize = before;
  }
}

/**
 * Keeps an A4 paper on as few sheets as it can, neatly: a paper a little too long for one sheet is
 * printed slightly smaller so it fits on one (never smaller than easy reading); a really long one
 * goes on two sheets, and the page tells the user to print on both sides of one sheet (front and back).
 */
export function PrintFit() {
  const t = useTranslations("papers");
  const [pages, setPages] = useState(1);
  // Side by side printing is offered when the paper, at full size, fills no more than the two sides.
  const [twoSides, setTwoSides] = useState(false);
  useEffect(() => {
    const fit = () => {
      let most = 1;
      let tallest = 0;
      document.querySelectorAll<HTMLElement>("article.paper").forEach((paper) => {
        const scales = paper.dataset.oneSheet === "1" ? ONE_SHEET_SCALES : SCALES;
        const heights = printedHeights(paper, scales);
        // The largest print that fits on one sheet.
        const one = scales.findIndex((s, i) => heights[i]! * s <= PAGE_H_MM - 1);
        const h = heights[Math.max(0, one)]!;
        let scale = scales[Math.max(0, one)]!;
        let n = 1;
        if (one < 0) {
          // Longer than one sheet even at the smallest size: measured at full size, on as few sheets as can be.
          n = Math.max(2, Math.ceil((heights[0]! * MIN_FIT) / PAGE_H_MM));
          // On two sheets and more, page breaks leave a little room unused.
          scale = Math.min(1, (n * PAGE_H_MM * (n > 1 ? 0.95 : 1)) / h);
          if (scale < MIN_FIT) scale = MIN_FIT;
        }
        paper.style.setProperty("--fit", scale.toFixed(3));
        tallest = Math.max(tallest, h * scale);
        most = Math.max(most, n);
      });
      setPages(most);
      // At the print scale the paper fills two sides at most (a little room lost where the sides meet).
      setTwoSides(most === 2 && tallest <= 2 * SIDE_MM - 12);
    };
    fit();
    let timer = 0;
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fit, 400);
    };
    window.addEventListener("beforeprint", fit);
    document.addEventListener("input", later);
    window.addEventListener("resize", later);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("beforeprint", fit);
      document.removeEventListener("input", later);
      window.removeEventListener("resize", later);
    };
  }, []);
  // One side at a time (printers that cannot print both sides by themselves): the front holds what fits,
  // the user turns the sheet over and puts it back, the back holds the rest.
  const [side, setSide] = useState<1 | 2 | null>(null);
  useEffect(() => {
    if (!side) return;
    const root = document.documentElement;
    document.querySelectorAll<HTMLElement>("article.paper").forEach((paper) => {
      const fit = Number(paper.style.getPropertyValue("--fit")) || 1;
      paper.style.setProperty("--front", `${frontSideEnd(paper, fit).toFixed(1)}mm`);
    });
    root.dataset.side = String(side);
    const done = () => {
      delete root.dataset.side;
      setSide(null);
    };
    window.addEventListener("afterprint", done, { once: true });
    const id = window.setTimeout(
      () =>
        void printPage().then(() => {
          // Sent to the printer program: the browser says nothing about the end of printing.
          if (agentConnected()) done();
        }),
      50,
    );
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("afterprint", done);
    };
  }, [side]);
  if (pages < 2) return null;
  return (
    <>
      <style>{side ? `@page { @bottom-right { content: "${side} / 2"; } }` : '@page { @bottom-right { content: counter(page) " / " counter(pages); } }'}</style>
      <style>{SIDE_CSS}</style>
      <div role="note" className="mx-auto max-w-2xl space-y-2 rounded-[8px] bg-accent-soft px-3 py-2 text-[0.8125rem] text-text print:hidden">
        <p>{t("twoSided", { pages })}</p>
        {twoSides ? (
          <>
            <p>{t("bySide")}</p>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setSide(1)} className={buttonClass("secondary", "sm")}>
                <Printer aria-hidden className="size-4" />
                {t("sideFront")}
              </button>
              <button type="button" onClick={() => setSide(2)} className={buttonClass("secondary", "sm")}>
                <Printer aria-hidden className="size-4" />
                {t("sideBack")}
              </button>
            </div>
          </>
        ) : null}
      </div>
    </>
  );
}

/**
 * Printing one side, at the paper's print scale: the front stops after the last whole line that fits,
 * the back starts with the next one (the front's part moved up and cut away).
 */
const SIDE_CSS =
  "@media print { " +
  'html[data-side="1"] article.paper { height: var(--front); overflow: hidden; } ' +
  'html[data-side="2"] article.paper { margin-top: calc(-1 * var(--front)) !important; clip-path: inset(var(--front) 0 0 0); } }';
