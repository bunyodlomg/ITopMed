import { CalendarPlus, CalendarDays, FlaskConical, HeartPulse, Phone, Wallet } from "lucide-react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { PButtonLink, PCard, PChip, PEmpty, PLinkCard, PSection, PTile } from "@/components/patient/ui";
import { PatientVisitCard } from "@/components/patient/visit-card";
import { rxDrugLabel } from "@/lib/rx";
import { parseTimes } from "@/lib/rx-schedule";
import { portalOverview } from "@/server/portal/data";
import { requirePatient } from "@/server/portal/guards";
import { listMyMedicines } from "@/server/portal/medicines";

/**
 * The patient's home: hello, the next visit in large type, four big actions,
 * today's medicines, the latest result and anything left to pay. Nothing else.
 */
export default async function PortalHomePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await requirePatient(slug);
  const [t, format, money, o, meds] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter(), portalOverview(p), listMyMedicines(p)]);
  const base = `/p/${p.tenant.slug}`;
  const tz = p.tenant.timezone;
  const next = o.next[0];
  const last = o.results[0];
  const abnormal = last ? last.items.reduce((n, i) => n + i.results.filter((x) => x.flag !== "NORMAL").length, 0) : 0;
  return (
    <>
      <h1 className="pt-2 text-balance text-[28px] font-bold leading-tight tracking-[-0.02em]">{t("patientApp.hello", { name: p.patient.firstName })}</h1>

      {next ? (
        <PatientVisitCard a={next} timeZone={tz} slug={p.tenant.slug} hero label={t("patientApp.nextVisit")} />
      ) : (
        <PEmpty icon={<CalendarDays aria-hidden />} text={t("patientApp.noVisit")} action={<PButtonLink href={`${base}/book`}>{t("patientApp.quick.book")}</PButtonLink>} />
      )}

      <div className="grid grid-cols-2 gap-3 [&>*:last-child:nth-child(odd)]:col-span-2">
        {/* With no visit planned, the card above already offers booking. */}
        {next ? <PTile href={`${base}/book`} icon={<CalendarPlus aria-hidden />} label={t("patientApp.quick.book")} tone="brand" /> : null}
        <PTile href={`${base}/readings`} icon={<HeartPulse aria-hidden />} label={t("patientApp.quick.pressure")} tone="danger" />
        {o.phone ? <PTile href={`tel:${o.phone.replace(/[^\d+]/g, "")}`} external icon={<Phone aria-hidden />} label={t("patientApp.quick.call")} tone="accent" /> : null}
        <PTile href={`${base}/invoices`} icon={<Wallet aria-hidden />} label={t("patientApp.quick.payments")} tone="warning" />
      </div>

      {o.balanceDueMinor > 0n ? (
        <PLinkCard href={`${base}/invoices`} className="bg-warning-soft">
          <p className="text-[18px] font-bold text-warning">{t("patientApp.due", { amount: money(o.balanceDueMinor, p.tenant.currency) })}</p>
          <p className="text-[15px] text-pa-ink-2">{t("patientApp.dueHint")}</p>
        </PLinkCard>
      ) : null}

      {meds.length ? (
        <PSection title={t("patientApp.myMedicines")} action={meds.length > 3 ? { href: `${base}/medicines`, label: t("patientApp.seeAll") } : undefined}>
          <PCard className="divide-y divide-pa-line p-0">
            {meds.slice(0, 3).map((m) => (
              <Link key={m.id} href={`${base}/medicines`} className="block space-y-2 px-5 py-4">
                <p className="break-words text-[17px] font-semibold">{rxDrugLabel(m)}</p>
                <p className="text-[15px] text-pa-ink-2">
                  {m.dose} · {m.frequency}
                </p>
                {parseTimes(m.times).length ? (
                  <div className="flex flex-wrap gap-2">
                    {parseTimes(m.times).map((time) => (
                      <PChip key={time} tone="brand">
                        <span className="tabular-nums">{time}</span>
                      </PChip>
                    ))}
                  </div>
                ) : null}
              </Link>
            ))}
          </PCard>
        </PSection>
      ) : null}

      {last ? (
        <PSection title={t("patientApp.lastResult")} action={{ href: `${base}/results`, label: t("patientApp.seeAll") }}>
          <PLinkCard href={`${base}/results/${last.id}`}>
            <div className="flex items-start gap-3">
              <span className="grid size-11 shrink-0 place-items-center rounded-full bg-pa-brand-soft text-pa-brand">
                <FlaskConical aria-hidden className="size-5" />
              </span>
              <div className="min-w-0 space-y-1.5">
                <p className="break-words text-[17px] font-semibold">{last.items.map((i) => i.name).join(", ")}</p>
                <p className="text-[15px] text-pa-ink-2">{format.dateTime(last.releasedAt ?? last.orderedAt, { day: "numeric", month: "long", timeZone: tz })}</p>
                <PChip tone={abnormal ? "warning" : "success"}>{abnormal ? t("portal.results.outOfRangeCount", { count: abnormal }) : t("portal.results.allNormal")}</PChip>
              </div>
            </div>
          </PLinkCard>
        </PSection>
      ) : null}
    </>
  );
}
