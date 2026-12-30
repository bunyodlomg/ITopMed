import type { ReactNode } from "react";
import { DocumentText, emphasize } from "@/components/document-text";
import { PaperHead, PaperWatermark } from "@/components/letterhead";
import { ShortPaperFoot } from "@/components/visit-paper-parts";
import type { PaperBlock, PaperView } from "@/lib/paper-archive";
import type { Letterhead } from "@/server/clinic/branding";

type Tr = (key: string, values?: Record<string, string | number>) => string;

const COLOURS = "[print-color-adjust:exact] [-webkit-print-color-adjust:exact]";

/** "Label: value" inside a study line: the labels stand out, the text stays as the doctor wrote it. */
function Line({ children }: { children: string }) {
  if (children.startsWith("!! ")) return <p data-highlight className={`border-l-4 border-warning bg-warning-soft px-2 py-0.5 font-semibold ${COLOURS}`}>{children.slice(3)}</p>;
  const m = /^([^:\d]{2,45}):(.+)$/.exec(children);
  return <p>{m ? <><strong className="font-semibold">{m[1]}:</strong>{m[2]}</> : children}</p>;
}

function Block({ block, visit }: { block: PaperBlock; visit: boolean }): ReactNode {
  if (block.t === "table") {
    return (
      <div className="overflow-x-auto" tabIndex={0} role="group">
        <table className={`w-full border-collapse text-[0.875rem] [overflow-wrap:normal] tabular-nums [&_td]:border [&_td]:border-border-strong [&_td]:px-2 [&_td]:py-0.5 [&_td:first-child]:font-semibold ${COLOURS}`}>
          <tbody>
            {block.rows.map((r, i) => (
              <tr key={i} className="even:bg-sunken">{r.map((c, k) => <td key={k}>{c}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (block.t === "part") {
    return (
      <p className="pt-1">
        <strong className="font-bold text-(--paper-ink)">{block.title}{block.text ? ": " : ""}</strong>
        {block.text}
      </p>
    );
  }
  if (block.t === "text") return <Line>{block.text}</Line>;
  if (visit) return <DocumentText lead="rest" text={block.t === "advice" ? `${block.title}:\n${block.lines.join("\n")}` : `${block.title}: ${block.lines.join("\n")}`} />;
  return (
    <section className={`break-inside-avoid rounded-r-[6px] border-l-[3px] border-(--paper-ink) bg-sunken px-3 py-1.5 ${COLOURS}`}>
      <p className="font-bold text-(--paper-ink)">{block.title}:</p>
      {block.lines.map((l, i) => <p key={i} className="font-medium">{emphasize(l.replace(/^!! /, ""))}</p>)}
    </section>
  );
}

/**
 * A paper from the doctor's Word archive on the clinic's own blank: letterhead, the patient and the day,
 * the text as it was written (organs, tables and the conclusion set apart), the doctor's line to sign.
 */
export function EarlierPaper({ view, who, date, head, t, mapLabel, watermark = true }: { view: PaperView; who: string; date: string; head: Letterhead; t: Tr; mapLabel: string; watermark?: boolean }) {
  return (
    <article
      data-one-sheet="1"
      style={{ "--paper-ink": head.ink } as React.CSSProperties}
      className={`paper relative isolate space-y-4 overflow-hidden rounded-[16px] border border-border bg-surface p-4 leading-normal sm:p-6 print:space-y-3 print:overflow-visible print:border-0 print:p-0 ${view.visit ? "text-[1rem] print:text-[1rem]" : "text-[0.9375rem] print:text-[0.875rem]"}`}
    >
      {watermark ? <PaperWatermark logo={head.logo} /> : null}
      <PaperHead data={head} locationLabel={mapLabel} />
      <header className="text-center">
        {view.over ? <p className="text-[0.8125rem] font-semibold text-text-2">{view.over}</p> : null}
        <h2 className="text-[1.1875rem] font-bold uppercase tracking-[0.04em]">{view.title || t("clinic.earlierPapers.untitled")}</h2>
      </header>
      <p className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 text-[1.125rem] font-semibold leading-snug">
        <span className="min-w-0 break-words"><strong className="font-bold">{t("clinic.earlierPapers.patient")}:</strong> {who}</span>
        <span className="whitespace-nowrap text-[1rem] tabular-nums"><strong className="font-bold">{t("clinic.earlierPapers.date")}:</strong> {date}</span>
      </p>
      <div className="space-y-1 [overflow-wrap:anywhere]">
        {view.blocks.map((b, i) => <Block key={i} block={b} visit={view.visit} />)}
      </div>
      {view.doctor ? (
        <ShortPaperFoot contact={{ name: view.doctor, phone: view.phone, telegram: null, messengers: view.messengers }} ink={head.ink} papers={null} channel={head.channelQr ? { qr: head.channelQr } : null} t={t} />
      ) : null}
    </article>
  );
}
