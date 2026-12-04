import { FlaskConical } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { PChip, PEmpty, PLinkCard, PNote, PTitle } from "@/components/patient/ui";
import { listMyResults } from "@/server/portal/data";
import { requirePatient } from "@/server/portal/guards";

/** Released results, newest first: what was tested, when, and in plain words whether all is normal. */
export default async function PortalResultsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await requirePatient(slug);
  const [t, format, results] = await Promise.all([getTranslations(), getFormatter(), listMyResults(p)]);
  const base = `/p/${p.tenant.slug}`;
  return (
    <>
      <PTitle title={t("portal.results.title")} subtitle={t("patientApp.resultsHint")} />
      {results.length === 0 ? (
        <PEmpty icon={<FlaskConical aria-hidden />} text={t("portal.results.none")} />
      ) : (
        <div className="space-y-3">
          {results.map((r) => {
            const abnormal = r.items.reduce((n, i) => n + i.results.filter((x) => x.flag !== "NORMAL").length, 0);
            return (
              <PLinkCard key={r.id} href={`${base}/results/${r.id}`}>
                <div className="space-y-2">
                  <p className="break-words text-[1.0625rem] font-semibold">{r.items.map((i) => i.name).join(", ")}</p>
                  <p className="text-[0.9375rem] text-pa-ink-2">{format.dateTime(r.releasedAt ?? r.orderedAt, { day: "numeric", month: "long", year: "numeric", timeZone: p.tenant.timezone })}</p>
                  <PChip tone={abnormal ? "warning" : "success"}>{abnormal ? t("portal.results.outOfRangeCount", { count: abnormal }) : t("portal.results.allNormal")}</PChip>
                </div>
              </PLinkCard>
            );
          })}
        </div>
      )}
      <PNote>{t("portal.results.disclaimer")}</PNote>
    </>
  );
}
