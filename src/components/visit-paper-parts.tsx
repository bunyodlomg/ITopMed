import { CalendarClock, FlaskConical, Stethoscope } from "lucide-react";

type Tr = (key: string, values?: Record<string, string | number>) => string;

export interface NextVisitView {
  /** DD.MM.YYYY */
  date: string;
  /** "09:40": the booked time (approximate: patients are seen in turn). */
  time: string | null;
  turn: number | null;
  services: string[];
  labs: string[];
  note: string;
}

/**
 * "Qayta ko'rik" at the foot of the visit paper: the day, the approximate time and the expected
 * turn the program booked, what will be done then (the clinic's services) and the tests to take
 * before coming. Printed in the paper's language.
 */
export function NextVisitBlock({ next, t }: { next: NextVisitView; t: Tr }) {
  return (
    <section aria-label={t("clinic.paper.next.title")} className="break-inside-avoid rounded-[12px] border-2 border-accent bg-accent-soft/40 px-4 py-3 [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
      <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 text-[0.9375rem] font-bold uppercase tracking-[0.03em] text-accent">
          <CalendarClock aria-hidden className="size-4" /> {t("clinic.paper.next.title")}
        </span>
        <span className="text-[1.0625rem] font-extrabold tabular-nums">{next.date}</span>
        {next.time ? <span className="text-[0.9375rem] font-semibold tabular-nums">{t("clinic.paper.next.about", { time: next.time })}</span> : null}
        {next.turn ? <span className="rounded-full bg-accent-solid px-2 py-px text-[0.8125rem] font-bold tabular-nums text-on-accent">{t("clinic.paper.next.turn", { turn: next.turn })}</span> : null}
      </p>
      {next.services.length ? (
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-[0.8125rem]">
          <span className="inline-flex items-center gap-1 font-semibold">
            <Stethoscope aria-hidden className="size-3.5 text-accent" /> {t("clinic.paper.next.services")}:
          </span>
          {next.services.map((s) => (
            <span key={s} className="rounded-[6px] border border-accent/40 bg-surface px-1.5 py-px font-medium">
              {s}
            </span>
          ))}
        </p>
      ) : null}
      {next.labs.length ? (
        <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[0.8125rem]">
          <span className="inline-flex items-center gap-1 font-semibold">
            <FlaskConical aria-hidden className="size-3.5 text-accent" /> {t("clinic.paper.next.labs")}:
          </span>
          {next.labs.map((s) => (
            <span key={s} className="rounded-[6px] border-l-4 border-warning bg-warning-soft px-1.5 py-px font-semibold">
              {s}
            </span>
          ))}
        </p>
      ) : null}
      {next.note ? <p className="mt-1.5 text-[0.8125rem]">{next.note}</p> : null}
      {next.time ? <p className="mt-1.5 text-[0.6875rem] text-text-2">{t("clinic.paper.next.approxHint")}</p> : null}
    </section>
  );
}

/** QR codes at the very foot of the paper: the patient's papers (portal) and the clinic's Telegram channel. */
export function PaperFoot({ papers, channel, t }: { papers: { url: string; qr: string } | null; channel: { url: string; qr: string } | null; t: Tr }) {
  if (!papers && !channel) return null;
  const item = (qr: string, title: string, hint: string, url: string) => (
    <figure className="flex min-w-0 items-center gap-2.5">
      {/* eslint-disable-next-line @next/next/no-img-element -- QR code generated on the server */}
      <img src={qr} alt="" width={64} height={64} className="shrink-0" />
      <figcaption className="min-w-0 text-[0.6875rem] leading-snug">
        <span className="block text-[0.75rem] font-bold">{title}</span>
        <span className="block text-text-2">{hint}</span>
        <span className="block break-all font-medium text-accent">{url.replace(/^https?:\/\//, "")}</span>
      </figcaption>
    </figure>
  );
  return (
    <footer className="grid break-inside-avoid gap-4 border-t border-dashed border-border-strong pt-3 sm:grid-cols-2 print:grid-cols-2">
      {papers ? item(papers.qr, t("clinic.paper.foot.papersTitle"), t("clinic.paper.foot.papersHint"), papers.url) : null}
      {channel ? item(channel.qr, t("clinic.paper.foot.channelTitle"), t("clinic.paper.foot.channelHint"), channel.url) : null}
    </footer>
  );
}
