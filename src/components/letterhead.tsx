import { BadgeCheck, MapPin, Phone, type LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { printedQuotes } from "@/lib/quotes";
import type { Letterhead as Data } from "@/server/clinic/branding";

/**
 * The clinic's logo large and faint behind an A4 paper's text, like a watermark on a letterhead
 * blank. Repeated on every printed page (fixed in print); decorative, never in the reading order.
 * The paper (article) must be `relative isolate`.
 */
export function PaperWatermark({ logo }: { logo: string | null }) {
  if (!logo) return null;
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 -z-10 flex items-center justify-center overflow-hidden print:fixed [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
      {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL uploaded by the clinic */}
      <img src={logo} alt="" className="w-[62%] max-w-[420px] object-contain opacity-[0.07] grayscale-[30%]" />
    </div>
  );
}

const legalOf = (d: Data) => (d.legalName && d.legalName.trim().toLowerCase() !== d.name.trim().toLowerCase() ? d.legalName : null);

function Detail({ icon: Icon, strong = false, children }: { icon: LucideIcon; strong?: boolean; children: string }) {
  return (
    <p className={`flex items-start gap-1.5 leading-snug ${strong ? "text-[0.875rem] font-bold tabular-nums" : "text-[0.75rem] font-medium text-text-2"}`}>
      <Icon aria-hidden className={`shrink-0 text-(--paper-ink) ${strong ? "mt-[0.1875rem] size-3.5" : "mt-0.5 size-3.5"}`} strokeWidth={2.25} />
      <span className="min-w-0 text-pretty break-words">{children}</span>
    </p>
  );
}

/**
 * The legal entity in the middle of the head, as large as its longest word and its length allow.
 * It never outgrows its third of the paper (cqi), so a word is not cut.
 */
function legalSize(legal: string): string {
  const word = Math.max(...legal.split(/\s+/).map((w) => w.length));
  if (word <= 10 && legal.length <= 24) return "text-[1.75rem] sm:text-[min(2rem,4.6cqi)] print:text-[min(2rem,4.6cqi)]";
  if (word <= 14 && legal.length <= 48) return "text-[1.25rem] sm:text-[min(1.25rem,2.9cqi)] print:text-[min(1.25rem,2.9cqi)]";
  return "text-[0.9375rem]";
}

function MapQr({ data, label, className }: { data: Data; label?: string; className: string }) {
  if (!data.locationQr) return null;
  return (
    <figure className={`shrink-0 text-center ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- QR code generated on the server */}
      <img src={data.locationQr} alt={label ?? ""} width={68} height={68} className="mx-auto" />
      {label ? <figcaption className="text-[0.625rem] text-text-2">{label}</figcaption> : null}
    </figure>
  );
}

/**
 * The head of a clinic whose logo says its name and that has a legal entity: the logo at the left, the
 * legal entity large in the exact middle of the sheet (both sides are equally wide), the map QR at the
 * right. Under the line one thin strip holds the address, phone and licence.
 */
function CentredHead({ data, legal, locationLabel }: { data: Data; legal: string; locationLabel?: string }) {
  const details = [
    { icon: MapPin, text: data.address, strong: false },
    { icon: Phone, text: data.phone, strong: true },
    { icon: BadgeCheck, text: data.license, strong: false },
  ].filter((d) => d.text);
  return (
    <header style={{ "--paper-ink": data.ink } as CSSProperties} className="@container [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
      <div className="grid items-center justify-items-center gap-x-3.5 gap-y-3 border-b-2 border-(--paper-ink) pb-2.5 sm:grid-cols-[1fr_33%_1fr] print:grid-cols-[1fr_33%_1fr]">
        {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL uploaded by the clinic */}
        <img src={data.logo!} alt={data.name} className="h-auto max-h-32 w-full max-w-[16rem] object-contain sm:max-w-none sm:object-left print:max-w-none print:object-left" />
        <p className={`max-w-full text-balance break-words text-center font-extrabold leading-[1.14] tracking-[0.01em] text-(--paper-ink) ${legalSize(legal)}`}>{printedQuotes(legal)}</p>
        <MapQr data={data} label={locationLabel} className="sm:justify-self-end print:justify-self-end" />
      </div>
      {details.length ? (
        <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 border-b border-border-strong py-1.5 text-[0.65625rem] font-medium leading-snug text-text-2">
          {details.map(({ icon: Icon, text, strong }) => (
            <p key={text} className={`flex min-w-0 items-start gap-1 ${strong ? "font-bold tabular-nums text-text" : ""}`}>
              <Icon aria-hidden className="mt-px size-3 shrink-0 text-(--paper-ink)" strokeWidth={2.25} />
              <span className="min-w-0 text-pretty break-words">{printedQuotes(text!)}</span>
            </p>
          ))}
        </div>
      ) : null}
    </header>
  );
}

/**
 * The top of an A4 paper. A logo that holds the clinic's name (a wordmark) stands alone, a third
 * of the sheet wide (38% of the printed width: 70 of 210 mm); an emblem stands beside the name.
 * Then the address, phone and licence, and the map QR on the right, closed by one line across the
 * sheet. A wordmark with a legal entity has its own layout (CentredHead). The line, the icons and
 * the name are in the logo's own dark colour (`data.ink`).
 */
export function PaperHead({ data, locationLabel }: { data: Data; locationLabel?: string }) {
  const legal = legalOf(data);
  const wordmark = data.logo !== null && data.wordmark;
  if (wordmark && legal) return <CentredHead data={data} legal={legal} locationLabel={locationLabel} />;
  const details = Boolean(!wordmark || data.address || data.phone || data.license);
  return (
    // The line is a border, not a background: it prints also with "background graphics" off.
    <header style={{ "--paper-ink": data.ink } as CSSProperties} className="@container border-b-2 border-(--paper-ink) pb-3.5 [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3 sm:flex-nowrap print:flex-nowrap">
        {data.logo ? (
          // eslint-disable-next-line @next/next/no-img-element -- inline data URL uploaded by the clinic
          <img src={data.logo} alt={wordmark ? data.name : ""} className={wordmark ? "h-auto max-h-32 w-full max-w-[16rem] shrink-0 object-contain object-left sm:w-[38%] sm:max-w-none print:w-[38%] print:max-w-none" : "size-16 shrink-0 object-contain sm:size-24 print:size-24"} />
        ) : null}
        {details ? (
          <div className={`flex min-w-0 flex-1 basis-44 flex-col justify-center gap-1 sm:basis-0 print:basis-0 ${data.logo ? "sm:self-stretch sm:border-l sm:border-border sm:pl-4 print:self-stretch print:border-l print:border-border print:pl-4" : ""}`}>
            {wordmark ? null : <p className="break-words text-[1.5rem] font-extrabold uppercase leading-none tracking-[0.03em] text-(--paper-ink)">{data.name}</p>}
            {legal ? <p className="break-words text-[0.9375rem] font-bold leading-snug">{legal}</p> : null}
            {data.address ? <Detail icon={MapPin}>{data.address}</Detail> : null}
            {data.phone ? <Detail icon={Phone} strong>{data.phone}</Detail> : null}
            {data.license ? <Detail icon={BadgeCheck}>{data.license}</Detail> : null}
          </div>
        ) : null}
        <MapQr data={data} label={locationLabel} className="ml-auto" />
      </div>
    </header>
  );
}

/**
 * Clinic letterhead on printed pages: PaperHead on A4 papers; `compact` is for narrow receipt
 * and ticket printers (58/80 mm). The name is left out when the logo already says it.
 */
export function Letterhead({ data, compact = false, locationLabel }: { data: Data; compact?: boolean; locationLabel?: string }) {
  if (!compact) return <PaperHead data={data} locationLabel={locationLabel} />;
  const legal = legalOf(data);
  const wordmark = data.logo !== null && data.wordmark;
  return (
    <header className="border-b border-dashed border-border-strong pb-2 text-center print:border-text">
      {data.logo ? (
        // eslint-disable-next-line @next/next/no-img-element -- inline data URL uploaded by the clinic
        <img src={data.logo} alt={wordmark ? data.name : ""} className={wordmark ? "mx-auto mb-1.5 h-auto max-h-24 w-[85%] max-w-[15rem] object-contain" : "mx-auto mb-1 max-h-12 w-auto"} />
      ) : null}
      {wordmark ? null : <p className="text-[1rem] font-bold uppercase leading-tight tracking-[0.02em]">{data.name}</p>}
      {legal ? <p className="text-[0.75rem] font-semibold leading-snug">{legal}</p> : null}
      {data.address ? <p className="text-[0.6875rem] leading-snug text-text-2 print:text-text">{data.address}</p> : null}
      {data.phone ? <p className="text-[0.75rem] font-bold tabular-nums">{data.phone}</p> : null}
    </header>
  );
}
