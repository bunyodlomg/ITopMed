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

/**
 * The top of an A4 paper: the logo in a soft round tile, the clinic's name large in its colour,
 * the legal entity, licence, address and phone under it, the map QR on the right, and a
 * two-tone band under it all. The logo also stands behind the text (PaperWatermark).
 */
export function PaperHead({ data, locationLabel }: { data: Data; locationLabel?: string }) {
  const legal = data.legalName && data.legalName.trim().toLowerCase() !== data.name.trim().toLowerCase() ? data.legalName : null;
  const contacts = [data.address, data.phone].filter(Boolean) as string[];
  return (
    <header className="[print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
      <div className="flex items-center gap-4">
        {data.logo ? (
          <div className="grid size-[4.5rem] shrink-0 place-items-center rounded-[18px] bg-accent-soft p-1.5">
            {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL uploaded by the clinic */}
            <img src={data.logo} alt="" className="max-h-full max-w-full object-contain" />
          </div>
        ) : null}
        <div className="min-w-0 flex-1">
          <p className="text-[1.5rem] font-extrabold uppercase leading-none tracking-[0.04em] text-accent">{data.name}</p>
          {legal ? <p className="mt-1 text-[0.8125rem] font-semibold leading-snug">{legal}</p> : null}
          {data.license ? <p className="text-[0.6875rem] leading-snug text-text-2">{data.license}</p> : null}
          {contacts.length ? <p className="mt-0.5 text-[0.75rem] font-medium leading-snug text-text-2">{contacts.join(" · ")}</p> : null}
        </div>
        {data.locationQr ? (
          <figure className="shrink-0 text-center">
            {/* eslint-disable-next-line @next/next/no-img-element -- QR code generated on the server */}
            <img src={data.locationQr} alt={locationLabel ?? ""} width={60} height={60} className="mx-auto" />
            {locationLabel ? <figcaption className="text-[0.5625rem] text-text-2">{locationLabel}</figcaption> : null}
          </figure>
        ) : null}
      </div>
      <div aria-hidden className="mt-3 flex h-[5px] overflow-hidden rounded-full">
        <span className="w-2/3 bg-accent" />
        <span className="flex-1 bg-accent-soft" />
      </div>
    </header>
  );
}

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
      <header className="border-b border-dashed border-border-strong pb-2 text-center print:border-text">
        {data.logo ? (
          // eslint-disable-next-line @next/next/no-img-element -- inline data URL uploaded by the clinic
          <img src={data.logo} alt="" className="mx-auto mb-1 max-h-12 w-auto" />
        ) : null}
        <p className="text-[1rem] font-bold uppercase leading-tight tracking-[0.02em]">{data.name}</p>
        {legal ? <p className="text-[0.6875rem] font-medium leading-snug">{legal}</p> : null}
        {data.address ? <p className="text-[0.6875rem] leading-snug text-text-2 print:text-text">{data.address}</p> : null}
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

