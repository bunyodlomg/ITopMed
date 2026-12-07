import type { ReactNode } from "react";

const TIME = String.raw`(?<![\d:])(?:[01]?\d|2[0-3]):[0-5]\d(?:\s?[-–]\s?(?:[01]?\d|2[0-3]):[0-5]\d)?(?![\d:])`;
const DOSE = String.raw`(?<![\p{L}\d.,])\d+(?:[.,]\d+)?\s?(?:mg|мг|mcg|мкг|ml|мл|g|г|ME|МЕ|ЕД|IU|%)(?![\p{L}])`;
const EMPHASIS = new RegExp(`(${TIME})|(${DOSE})`, "gu");

/** A medicine line with its intake times in red and its doses in bold. */
export function emphasize(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(EMPHASIS)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      m[1] ? (
        <strong key={m.index} data-time className="font-semibold text-danger">
          {m[0]}
        </strong>
      ) : (
        <strong key={m.index} className="font-bold">
          {m[0]}
        </strong>
      ),
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Printed document text with light, safe formatting (no HTML from users):
 *  - "# Title" lines are centred headings;
 *  - "Label: text" lines show the label in bold ("Tashxis:", "Bemor:") when the
 *    label is short and has no digits;
 *  - "1. ..." lines are a numbered list with a hanging indent; in them, as on the
 *    doctor's own Word papers, intake times ("08:00", "8:30-20:30") are red and
 *    doses ("5 mg", "6,25мг", "100,0 мл") bold;
 *  - "!! ..." lines are highlighted like a marker pen (lab tests the patient
 *    still has to take — doctors colour them so patients do not skip them);
 *  - empty lines are paragraph breaks.
 */
export function DocumentText({ text }: { text: string }) {
  const lines = text.split("\n");
  return (
    <div className="space-y-1 [overflow-wrap:anywhere]">
      {lines.map((line, i) => {
        if (!line.trim()) return <div key={i} className="h-2" aria-hidden />;
        if (line.startsWith("!! ")) {
          return (
            <p key={i} data-highlight className="border-l-4 border-warning bg-warning-soft px-2 py-0.5 font-semibold [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
              {line.slice(3)}
            </p>
          );
        }
        if (line.startsWith("# ")) return <p key={i} className="pt-1 text-center text-[1.0625rem] font-bold uppercase tracking-[0.03em]">{line.slice(2)}</p>;
        const numbered = /^(\d{1,2})[.)]\s+(.*)$/.exec(line);
        if (numbered) {
          return (
            <p key={i} className="grid grid-cols-[1.6em_1fr] pl-2">
              <span>{numbered[1]}.</span>
              <span>{emphasize(numbered[2]!)}</span>
            </p>
          );
        }
        const label = /^([^:\d\n]{2,40}):(.*)$/.exec(line);
        if (label) {
          return (
            <p key={i} className="whitespace-pre-wrap">
              <strong className="font-semibold">{label[1]}:</strong>
              {label[2]}
            </p>
          );
        }
        return (
          <p key={i} className="whitespace-pre-wrap">
            {line}
          </p>
        );
      })}
    </div>
  );
}
