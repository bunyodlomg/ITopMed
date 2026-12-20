import { Alert } from "@/components/ui/primitives";
import { HeaderFooterHint, PrintFit } from "./print-button";

/**
 * Paper size for printing: A4/A5 pages, or the 80 mm / 58 mm rolls of receipt
 * (thermal) printers. Thermal printers are ordinary Windows printers: choose
 * the receipt printer in the print dialog (or make it the default), or let the
 * "ITop Med Printer" program print without the dialog (data-paper tells it which
 * printer a page belongs to, see src/lib/print-agent.ts).
 */
export type PaperWidth = "a4" | "80" | "58";

export function paperFrom(v: string | undefined): PaperWidth {
  return v === "80" || v === "58" ? v : "a4";
}

export function PaperStyle({ width }: { width: PaperWidth }) {
  // A page-margin box of our own keeps the browser's header and footer (date, tab title, web address)
  // off the paper: an invisible one on a one-sheet paper, the page number ("1 / 2") on a longer one.
  // A4 papers are kept on one sheet when they nearly fit (PrintFit: a little smaller), and a long one
  // breaks between lines, never inside one, with each heading kept with what follows it.
  if (width === "a4")
    return (
      <>
        <style data-paper="a4">{'@page { size: A4; margin: 11mm 13mm 12mm; @bottom-right { content: "\\00a0"; font: 8pt sans-serif; color: #777; } } @media print { article.paper { zoom: var(--fit, 1); } article.paper p, article.paper li, article.paper tr, article.paper img { break-inside: avoid; } article.paper h1, article.paper h2, article.paper h3 { break-after: avoid; } }'}</style>
        <PrintFit />
        <HeaderFooterHint />
      </>
    );
  const mm = Number(width);
  // A 58 mm head prints only the middle 48 mm: wider text would lose its edges.
  const side = mm === 58 ? 5 : 2;
  return (
    <style data-paper={width}>{`@page { size: ${mm}mm auto; margin: 2mm ${side}mm; } @media print { html, body { width: ${mm - 2 * side}mm; } body { font-size: ${mm === 58 ? 11 : 12}px; } }`}</style>
  );
}

/** Tailwind width of the on-screen preview for each paper. */
export const PAPER_PREVIEW: Record<PaperWidth, string> = { a4: "max-w-2xl", "80": "max-w-[320px]", "58": "max-w-[240px]" };

/** Shown instead of a paper the desk may not print yet (visit not finished, bill not settled…) or a doctor may not print at all. */
export function DeskPrintRefused({ title, message }: { title: string; message: string }) {
  return (
    <div className="mx-auto max-w-xl">
      <Alert tone="warning" title={title}>
        {message}
      </Alert>
    </div>
  );
}
