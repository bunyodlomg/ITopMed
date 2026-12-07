"use client";

import { Check, PencilLine, Printer } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState, useSyncExternalStore } from "react";

const noSubscribe = () => () => {};
import { buttonClass } from "./ui/primitives";

/**
 * Print button. `editable`: a medical paper the doctor may adjust before printing
 * (a word, a line, a whole paragraph) right on the page; the change is for this
 * printout only and is not saved in the record. Never for money papers (receipts).
 */
export function PrintButton({ label, editable }: { label: string; editable?: boolean }) {
  const t = useTranslations("papers");
  const [editing, setEditing] = useState(false);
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
      <button type="button" onClick={() => window.print()} className={buttonClass(editing ? "secondary" : "primary")}>
        <Printer aria-hidden className="size-4" />
        {label}
      </button>
    </span>
  );
}

/** Opens the print dialog once the page is shown, when the link asked for it (?print=1). */
export function AutoPrint() {
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("print") !== "1") return;
    const id = window.setTimeout(() => window.print(), 350);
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
    <p role="note" className="mx-auto max-w-2xl rounded-[12px] bg-warning-soft px-3 py-2 text-[0.8125rem] text-text print:hidden">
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

/** How tall the paper prints (mm), measured on a hidden copy laid out like the printout. */
function printedHeight(paper: HTMLElement): number {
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
  document.body.appendChild(copy);
  const h = copy.getBoundingClientRect().height / PX_PER_MM;
  copy.remove();
  root.style.fontSize = before;
  return h;
}

/**
 * Keeps an A4 paper on as few sheets as it can, neatly: a paper a little too long for one sheet is
 * printed slightly smaller so it fits on one (never smaller than easy reading); a really long one
 * goes on two sheets, and the page tells the user to print on both sides of one sheet (front and back).
 */
export function PrintFit() {
  const t = useTranslations("papers");
  const [pages, setPages] = useState(1);
  useEffect(() => {
    const fit = () => {
      let most = 1;
      document.querySelectorAll<HTMLElement>("article.paper").forEach((paper) => {
        const h = printedHeight(paper);
        let scale = 1;
        let n = 1;
        if (h > PAGE_H_MM) {
          n = Math.ceil((h * MIN_FIT) / PAGE_H_MM);
          // On two sheets and more, page breaks leave a little room unused.
          scale = Math.min(1, (n * PAGE_H_MM * (n > 1 ? 0.95 : 1)) / h);
          if (scale < MIN_FIT) scale = MIN_FIT;
        }
        paper.style.setProperty("--fit", scale.toFixed(3));
        most = Math.max(most, n);
      });
      setPages(most);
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
  if (pages < 2) return null;
  return (
    <>
    <style>{'@page { @bottom-right { content: counter(page) " / " counter(pages); } }'}</style>
    <p role="note" className="mx-auto max-w-2xl rounded-[12px] bg-accent-soft px-3 py-2 text-[0.8125rem] text-text print:hidden">
      {t("twoSided", { pages })}
    </p>
    </>
  );
}
