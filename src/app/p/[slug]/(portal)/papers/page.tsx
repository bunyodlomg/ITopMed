import { FileText } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { PChip, PEmpty, PNote, PTitle } from "@/components/patient/ui";
import { requirePatient } from "@/server/portal/guards";
import { listMyPapers } from "@/server/portal/papers";

/**
 * "My papers" (where the QR code on a printed paper leads): every paper the clinic printed for the
 * patient, newest first and grouped by day, each opening as a PDF to view, save or print.
 */
export default async function PortalPapersPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await requirePatient(slug);
  const [t, format, papers] = await Promise.all([getTranslations(), getFormatter(), listMyPapers(p)]);
  const tz = p.tenant.timezone;
  const days = new Map<string, typeof papers>();
  for (const x of papers) {
    const key = format.dateTime(x.issuedAt, { day: "numeric", month: "long", year: "numeric", timeZone: tz });
    days.set(key, [...(days.get(key) ?? []), x]);
  }
  return (
    <>
      <PTitle title={t("portal.papers.title")} subtitle={t("portal.papers.subtitle")} />
      {papers.length === 0 ? (
        <PEmpty icon={<FileText aria-hidden />} text={t("portal.papers.none")} />
      ) : (
        <div className="space-y-5">
          {[...days].map(([day, list]) => (
            <section key={day} className="space-y-2" aria-label={day}>
              <h2 className="px-1 text-[0.9375rem] font-semibold text-pa-ink-2">{day}</h2>
              {list.map((x) => (
                <a key={x.id} href={`/p/${p.tenant.slug}/papers/${x.id}`} target="_blank" rel="noopener" className="flex min-h-14 items-center gap-3 rounded-[24px] bg-pa-card p-4 shadow-[0_1px_2px_rgb(0_0_0/0.04)] active:scale-[0.99]">
                  <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-full bg-pa-brand-soft text-pa-brand">
                    <FileText className="size-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-[1.0625rem] font-semibold">{x.title}</span>
                    <span className="mt-1 block"><PChip tone="brand">{t(`portal.papers.kind.${x.kind}` as never)}</PChip></span>
                  </span>
                  <span className="shrink-0 text-[0.875rem] font-semibold text-pa-brand">{t("portal.papers.open")}</span>
                </a>
              ))}
            </section>
          ))}
        </div>
      )}
      <PNote>{t("portal.papers.note")}</PNote>
    </>
  );
}
