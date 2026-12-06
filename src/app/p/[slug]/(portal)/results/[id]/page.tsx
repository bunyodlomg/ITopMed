import { CatalogName } from "@/components/catalog-name";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { referenceRange } from "@/components/lab";
import { PCard, PChip, PNote, PTitle } from "@/components/patient/ui";
import { PrintButton } from "@/components/print-button";
import { requestMeta } from "@/server/http";
import { getMyResult } from "@/server/portal/data";
import { requirePatient } from "@/server/portal/guards";

/** One released result: each value on its own line, large, with the normal range and a plain word. */
export default async function PortalResultPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const p = await requirePatient(slug);
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const r = await getMyResult(p, id, await requestMeta());
  if (!r) notFound();
  const tz = p.tenant.timezone;
  const name = [p.patient.lastName, p.patient.firstName, p.patient.middleName].filter(Boolean).join(" ");
  return (
    <>
      <p className="hidden text-[0.875rem] print:block">
        {p.tenant.name} · {name} · {p.patient.mrn} · {r.number}
      </p>
      <PTitle
        back={{ href: `/p/${p.tenant.slug}/results`, label: t("patientApp.back") }}
        title={r.items.map((i) => i.name).join(", ")}
        subtitle={[format.dateTime(r.verifiedAt ?? r.orderedAt, { day: "numeric", month: "long", year: "numeric", timeZone: tz }), r.doctor?.fullName].filter(Boolean).join(" · ")}
      />
      {r.items.map((item) => (
        <PCard key={item.id} className="p-0">
          {r.items.length > 1 ? <h2 className="px-5 pb-1 pt-4 text-[1.125rem] font-bold"><CatalogName name={item.name} /></h2> : null}
          <ul className="divide-y divide-pa-line">
            {item.results
              .slice()
              .sort((a, b) => a.analyte.sortOrder - b.analyte.sortOrder)
              .map((x) => (
                <li key={x.id} className="space-y-1 px-5 py-4">
                  <p className="break-words text-[1rem] text-pa-ink-2">{x.analyte.name}</p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-[1.5rem] font-bold tabular-nums">
                      {x.value.toString()} <span className="text-[0.9375rem] font-medium text-pa-ink-3">{x.unit}</span>
                    </p>
                    <PChip tone={x.flag === "NORMAL" ? "success" : "warning"}>{t(`labFlag.${x.flag}` as never)}</PChip>
                  </div>
                  {x.refLow || x.refHigh ? <p className="text-[0.9375rem] tabular-nums text-pa-ink-3">{t("patientApp.normalRange", { range: referenceRange(x.refLow, x.refHigh) })}</p> : null}
                </li>
              ))}
          </ul>
        </PCard>
      ))}
      <PNote>{t("portal.results.disclaimer")}</PNote>
      <div className="print:hidden">
        <PrintButton label={t("portal.results.print")} />
      </div>
    </>
  );
}
