import type { Letterhead as Data } from "@/server/clinic/branding";

/**
 * Clinic letterhead on printed pages: the logo and the clinic's own name in large
 * letters (what patients know: "FARHOD MEDSERVIS"), the legal entity, licence,
 * address and phone in small type under it, and the map QR code when the clinic
 * set a location link. `compact` is for narrow receipt and ticket printers (58/80 mm).
 */
export function Letterhead({ data, compact = false, locationLabel }: { data: Data; compact?: boolean; locationLabel?: string }) {
  const legal = data.legalName && data.legalName.trim().toLowerCase() !== data.name.trim().toLowerCase() ? data.legalName : null;
  if (compact) {
    return (
      <header className="border-b border-dashed border-border-strong pb-2 text-center">
        {data.logo ? (
          // eslint-disable-next-line @next/next/no-img-element -- inline data URL uploaded by the clinic
          <img src={data.logo} alt="" className="mx-auto mb-1 max-h-12 w-auto" />
        ) : null}
        <p className="text-[1rem] font-bold uppercase leading-tight tracking-[0.02em]">{data.name}</p>
        {legal ? <p className="text-[0.6875rem] font-medium leading-snug">{legal}</p> : null}
        {data.address ? <p className="text-[0.6875rem] leading-snug text-text-2">{data.address}</p> : null}
        {data.phone ? <p className="text-[0.6875rem] font-semibold">{data.phone}</p> : null}
      </header>
    );
  }
  return (
    <header className="flex items-center gap-4 border-b-[3px] border-accent pb-3 [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
      {data.logo ? (
        // eslint-disable-next-line @next/next/no-img-element -- inline data URL uploaded by the clinic
        <img src={data.logo} alt="" className="h-20 w-20 shrink-0 object-contain" />
      ) : null}
      <div className="min-w-0 flex-1">
        <p className="text-[1.5rem] font-extrabold uppercase leading-none tracking-[0.03em] text-accent">{data.name}</p>
        {legal ? <p className="mt-1 text-[0.8125rem] font-semibold leading-snug">{legal}</p> : null}
        {data.license ? <p className="text-[0.71875rem] leading-snug text-text-2">{data.license}</p> : null}
        {data.address ? <p className="text-[0.71875rem] leading-snug text-text-2">{data.address}</p> : null}
        {data.phone ? <p className="text-[0.78125rem] font-semibold leading-snug">{data.phone}</p> : null}
      </div>
      {data.locationQr ? (
        <figure className="shrink-0 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- QR code generated on the server */}
          <img src={data.locationQr} alt={locationLabel ?? ""} width={64} height={64} className="mx-auto" />
          {locationLabel ? <figcaption className="text-[0.625rem] text-text-2">{locationLabel}</figcaption> : null}
        </figure>
      ) : null}
    </header>
  );
}

/** The clinic's name and phone at the foot of an A4 paper, so a single page always says where it came from. */
export function PaperFooter({ data }: { data: Data }) {
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-2 border-t border-border-strong pt-2 text-center text-[0.71875rem] text-text-2">
      {data.logo ? (
        // eslint-disable-next-line @next/next/no-img-element -- inline data URL uploaded by the clinic
        <img src={data.logo} alt="" className="h-4 w-4 object-contain" />
      ) : null}
      <span className="font-semibold text-text">{data.name}</span>
      {[data.phone, data.address].filter(Boolean).map((x) => (
        <span key={x}>· {x}</span>
      ))}
    </p>
  );
}
