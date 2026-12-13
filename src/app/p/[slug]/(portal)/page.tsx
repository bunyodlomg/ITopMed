import { CalendarDays, CalendarPlus, FileText, FlaskConical, Phone, Pill, Wallet } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { PButtonLink, PCard, PMenuRow } from "@/components/patient/ui";
import { PatientVisitCard } from "@/components/patient/visit-card";
import { portalOverview } from "@/server/portal/data";
import { requirePatient } from "@/server/portal/guards";
import { listMyMedicines } from "@/server/portal/medicines";
import { bookableDoctors } from "@/server/portal/booking";
import { rxDrugLabel } from "@/lib/rx";
import { nextDose, nowHmIn } from "@/lib/rx-schedule";

/**
 * The patient's home, white and blue: hello, the next visit (or how to book one),
 * then everything else as one plain list — each row says what is new there
 * (the last result, how many medicines, what is left to pay).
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
  const dose = nextDose(meds, nowHmIn(tz));
  const phone = o.phone ? o.phone.replace(/[^\d+]/g, "") : null;
  // Online booking off (no doctor takes it): offer the clinic's phone instead of a dead end.
  const canBook = (await bookableDoctors(p)).length > 0;
  return (
    <>
      <h1 className="pt-1 text-balance text-[1.5rem] font-bold leading-tight tracking-[-0.01em]">{t("patientApp.hello", { name: p.patient.firstName })}</h1>

      {next ? (
        <PatientVisitCard a={next} timeZone={tz} slug={p.tenant.slug} label={next.status === "IN_PROGRESS" || next.status === "CHECKED_IN" ? t("patientApp.todayVisit") : t("patientApp.nextVisit")} />
      ) : (
        <PCard className="space-y-4">
          <div className="flex items-center gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-full bg-pa-brand-soft text-pa-brand">
              <CalendarDays aria-hidden className="size-5" />
            </span>
            <p className="min-w-0 text-pretty text-[1.0625rem] text-pa-ink-2">{t("patientApp.noVisit")}</p>
          </div>
          {canBook ? (
            <PButtonLink href={`${base}/book`}>
              <CalendarPlus aria-hidden className="size-5" />
              {t("patientApp.quick.book")}
            </PButtonLink>
          ) : phone ? (
            <PButtonLink href={`tel:${phone}`}>
              <Phone aria-hidden className="size-5" />
              {t("patientApp.callToBook")}
            </PButtonLink>
          ) : null}
        </PCard>
      )}

      <nav aria-label={t("patientApp.menu.label")}>
        <PCard className="divide-y divide-pa-line overflow-hidden p-0">
          {next && canBook ? <PMenuRow href={`${base}/book`} icon={<CalendarPlus aria-hidden />} label={t("patientApp.quick.book")} /> : null}
          <PMenuRow
            href={`${base}/results`}
            icon={<FlaskConical aria-hidden />}
            label={t("patientApp.menu.results")}
            sub={
              last
                ? [
                    format.dateTime(last.releasedAt ?? last.orderedAt, { day: "numeric", month: "long", timeZone: tz }),
                    abnormal ? t("portal.results.outOfRangeCount", { count: abnormal }) : t("portal.results.allNormal"),
                  ].join(" · ")
                : undefined
            }
          />
          <PMenuRow href={`${base}/papers`} icon={<FileText aria-hidden />} label={t("patientApp.menu.papers")} sub={t("portal.papers.subtitle")} />
          <PMenuRow href={`${base}/medicines`} icon={<Pill aria-hidden />} label={t("patientApp.menu.medicines")} sub={dose ? t(dose.tomorrow ? "patientApp.menu.nextDoseTomorrow" : "patientApp.menu.nextDose", { time: dose.time, name: rxDrugLabel(dose.med) }) : meds.length ? t("patientApp.menu.medicinesCount", { count: meds.length }) : undefined} />
          <PMenuRow
            href={`${base}/invoices`}
            icon={<Wallet aria-hidden />}
            label={t("patientApp.quick.payments")}
            tone={o.balanceDueMinor > 0n ? "warning" : "brand"}
            sub={o.balanceDueMinor > 0n ? t("patientApp.due", { amount: money(o.balanceDueMinor, p.tenant.currency) }) : undefined}
            subTone={o.balanceDueMinor > 0n ? "warning" : undefined}
          />
          {phone ? <PMenuRow href={`tel:${phone}`} external icon={<Phone aria-hidden />} label={t("patientApp.quick.call")} sub={o.phone} /> : null}
        </PCard>
      </nav>
    </>
  );
}
