import { CalendarClock, FileText, FlaskConical, Phone, Send, Stethoscope } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { TelegramMark, WhatsAppMark } from "@/components/messenger-marks";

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

const PRINT_COLOURS = "[print-color-adjust:exact] [-webkit-print-color-adjust:exact]";

/** The tests to take, one small line under the recommendations; still marked, so that they are not skipped. */
export function LabsToTake({ labs, t }: { labs: string[]; t: Tr }) {
  if (!labs.length) return null;
  return (
    <section className={`break-inside-avoid rounded-r-[6px] border-l-[3px] border-warning bg-warning-soft/60 px-2 py-1 text-[0.75rem] leading-snug ${PRINT_COLOURS}`}>
      <p>
        <FlaskConical aria-hidden className="mr-1 inline size-3.5 align-[-0.15em] text-warning" />
        <strong className="font-semibold">{t("clinic.rx.labsToTake")}</strong> {labs.join(" · ")}
      </p>
    </section>
  );
}

/**
 * "Qayta ko'rik" near the foot of the visit paper, kept small: the day, the approximate time and the
 * expected turn the program booked, what will be done then (the clinic's services) and the tests to
 * take before coming. Printed in the paper's language.
 */
export function NextVisitBlock({ next, t }: { next: NextVisitView; t: Tr }) {
  const more = [
    { icon: Stethoscope, label: t("clinic.paper.next.services"), list: next.services },
    { icon: FlaskConical, label: t("clinic.paper.next.labs"), list: next.labs },
  ].filter((x) => x.list.length);
  return (
    <section aria-label={t("clinic.paper.next.title")} className={`break-inside-avoid rounded-[8px] border border-accent bg-accent-soft/40 px-2.5 py-1.5 text-[0.75rem] leading-snug ${PRINT_COLOURS}`}>
      <p className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
        <span className="inline-flex items-center gap-1 font-bold uppercase tracking-[0.03em] text-accent">
          <CalendarClock aria-hidden className="size-3.5" /> {t("clinic.paper.next.title")}
        </span>
        <span className="text-[0.875rem] font-extrabold tabular-nums">{next.date}</span>
        {next.time ? <span className="font-semibold tabular-nums">{t("clinic.paper.next.about", { time: next.time })}</span> : null}
        {next.turn ? <span className="font-semibold tabular-nums">· {t("clinic.paper.next.turn", { turn: next.turn })}</span> : null}
        {next.time ? <span className="text-[0.625rem] text-text-2">{t("clinic.paper.next.approxHint")}</span> : null}
      </p>
      {more.length || next.note ? (
        <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5">
          {more.map(({ icon: Icon, label, list }) => (
            <span key={label}>
              <Icon aria-hidden className="mr-1 inline size-3 align-[-0.1em] text-accent" />
              <strong className="font-semibold">{label}:</strong> {list.join(", ")}
            </span>
          ))}
          {next.note ? <span>{next.note}</span> : null}
        </p>
      ) : null}
    </section>
  );
}

export interface DoctorContact {
  name: string;
  phone: string | null;
  telegram: string | null;
  /** The phone also answers on Telegram and WhatsApp. */
  messengers: boolean;
}

/**
 * The very foot of the visit paper: the doctor's line to sign, then small QR codes (the patient's papers
 * in the portal, the clinic's Telegram channel) and, in the bottom right corner, whom to call.
 */
export function PaperFoot({ sign, contact, ink, papers, channel, t }: { sign: string | null; contact: DoctorContact | null; ink: string; papers: { url: string; qr: string } | null; channel: { url: string; qr: string } | null; t: Tr }) {
  if (!sign && !contact && !papers && !channel) return null;
  const item = (qr: string, title: string, hint: string, url: string) => (
    <figure className="flex min-w-0 flex-1 basis-40 items-center gap-2">
      {/* eslint-disable-next-line @next/next/no-img-element -- QR code generated on the server */}
      <img src={qr} alt="" width={54} height={54} className="shrink-0" />
      <figcaption className="min-w-0 text-[0.5625rem] leading-tight">
        <span className="block text-[0.6875rem] font-bold">{title}</span>
        <span className="block text-text-2">{hint}</span>
        <span className="block font-medium text-accent [overflow-wrap:anywhere]">{url.replace(/^https?:\/\//, "").replace(/\/login\?.*$/, "")}</span>
      </figcaption>
    </figure>
  );
  const label = sign ? /^([^:]{2,40}:)(.*)$/.exec(sign) : null;
  return (
    <footer style={{ "--paper-ink": ink } as CSSProperties} className="break-inside-avoid">
      {sign ? (
        <p className="flex flex-wrap items-end gap-x-3 text-[0.875rem] leading-snug">
          <span>{label ? <><strong className="font-semibold">{label[1]}</strong>{label[2]}</> : sign}</span>
          <span aria-hidden className="mb-0.5 inline-block w-40 border-b border-text" />
        </p>
      ) : null}
      {contact || papers || channel ? (
        <div className={`mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-(--paper-ink) pt-2 sm:flex-nowrap print:flex-nowrap ${PRINT_COLOURS}`}>
          {papers ? item(papers.qr, t("clinic.paper.foot.papersTitle"), t("clinic.paper.foot.papersHint"), papers.url) : null}
          {channel ? item(channel.qr, t("clinic.paper.foot.channelTitle"), t("clinic.paper.foot.channelHint"), channel.url) : null}
          {contact ? (
            <address className="ml-auto max-w-full shrink-0 border-l-[3px] border-(--paper-ink) pl-3 not-italic leading-snug">
              <p className="text-[1.0625rem] font-extrabold text-(--paper-ink)">{contact.name}</p>
              {contact.phone ? (
                <p className="whitespace-nowrap text-[0.875rem] font-bold tabular-nums">
                  <Phone aria-hidden className="mr-1.5 inline size-3.5 align-[-0.15em] text-(--paper-ink)" />
                  <span className="font-medium">{t("clinic.paper.foot.phone")}:</span> {contact.phone}
                </p>
              ) : null}
              {contact.telegram ? (
                <p className="whitespace-nowrap text-[0.875rem] font-bold">
                  <Send aria-hidden className="mr-1.5 inline size-3.5 align-[-0.15em] text-(--paper-ink)" />
                  <span className="font-medium">{t("clinic.paper.foot.telegram")}:</span> {contact.telegram}
                </p>
              ) : null}
            </address>
          ) : null}
        </div>
      ) : null}
    </footer>
  );
}

/**
 * The foot of the short visit paper: the QR codes without any wording (a small mark says which is which),
 * then a line for the signature and the seal, the doctor's name after it and the phone under the name.
 */
export function ShortPaperFoot({ contact, ink, papers, channel, t }: { contact: DoctorContact; ink: string; papers: { qr: string } | null; channel: { qr: string } | null; t: Tr }) {
  const code = (qr: string, title: string, mark: ReactNode) => (
    <figure className="relative shrink-0">
      {/* eslint-disable-next-line @next/next/no-img-element -- QR code generated on the server */}
      <img src={qr} alt={title} width={64} height={64} />
      <figcaption aria-hidden className="mt-0.5 flex justify-center">{mark}</figcaption>
    </figure>
  );
  return (
    <footer style={{ "--paper-ink": ink } as CSSProperties} className={`break-inside-avoid border-t border-(--paper-ink) pt-2 ${PRINT_COLOURS}`}>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 sm:flex-nowrap print:flex-nowrap">
        <div className="flex gap-5">
          {papers ? code(papers.qr, t("clinic.paper.foot.papersTitle"), <FileText className="size-3.5 text-(--paper-ink)" />) : null}
          {channel ? code(channel.qr, t("clinic.paper.foot.channelTitle"), <TelegramMark className="size-3.5" />) : null}
        </div>
        <address className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] gap-x-3 sm:w-auto sm:grid-cols-[11rem_auto] print:w-auto print:grid-cols-[11rem_auto] gap-y-1 pt-6 not-italic leading-snug">
          <span aria-hidden className="mb-1 self-end border-b border-text" />
          <span className="text-[1.1875rem] font-extrabold text-(--paper-ink) sm:whitespace-nowrap print:whitespace-nowrap">{contact.name}</span>
          {contact.phone ? (
            <span className="col-start-2 flex items-center gap-1.5 whitespace-nowrap text-[1rem] font-bold tabular-nums">
              {contact.messengers ? <><TelegramMark className="size-[1.125rem]" /><WhatsAppMark className="size-[1.125rem]" /></> : <Phone aria-hidden className="size-4 text-(--paper-ink)" />}
              {contact.phone}
            </span>
          ) : null}
          {contact.telegram && !contact.messengers ? (
            <span className="col-start-2 flex items-center gap-1.5 whitespace-nowrap text-[1rem] font-bold"><TelegramMark className="size-[1.125rem]" />{contact.telegram}</span>
          ) : null}
        </address>
      </div>
    </footer>
  );
}
