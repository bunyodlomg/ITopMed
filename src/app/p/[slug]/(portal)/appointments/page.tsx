import { CalendarDays, CalendarPlus } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { PButtonLink, PCard, PChip, PEmpty, PNote, PSection, PTitle, type PTone } from "@/components/patient/ui";
import { PatientVisitCard } from "@/components/patient/visit-card";
import { Alert } from "@/components/ui/primitives";
import { listMyAppointments } from "@/server/portal/data";
import { bookableDoctors } from "@/server/portal/booking";
import { requirePatient } from "@/server/portal/guards";
import { portalCancelAction } from "../../../../portal-actions";

const PAST_TONE: Record<string, PTone> = { COMPLETED: "success", CANCELLED: "neutral", NO_SHOW: "danger" };

/** Visits: book a new one, the coming ones as big cards, the past ones as a short list. */
export default async function PortalAppointmentsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ booked?: string }> }) {
  const { slug } = await params;
  const { booked } = await searchParams;
  const p = await requirePatient(slug);
  const [t, format, list] = await Promise.all([getTranslations(), getFormatter(), listMyAppointments(p)]);
  const tz = p.tenant.timezone;
  const base = `/p/${p.tenant.slug}`;
  const canBook = (await bookableDoctors(p)).length > 0;
  return (
    <>
      <PTitle title={t("portal.appointments.title")} />
      {booked ? (
        <div role="status">
          <Alert tone="success">{t("portal.book.booked")}</Alert>
        </div>
      ) : null}
      {canBook ? (
        <PButtonLink href={`${base}/book`}>
          <CalendarPlus aria-hidden className="size-5" />
          {t("patientApp.quick.book")}
        </PButtonLink>
      ) : null}

      <PSection title={t("patientApp.upcoming")}>
        {list.upcoming.length === 0 ? (
          <PEmpty icon={<CalendarDays aria-hidden />} text={t("patientApp.noVisit")} />
        ) : (
          <div className="space-y-3">
            {list.upcoming.map((a) => (
              <PatientVisitCard key={a.id} a={a} timeZone={tz} slug={p.tenant.slug} cancelAction={portalCancelAction} />
            ))}
            <PNote>{t("portal.appointments.cancelRule")}</PNote>
          </div>
        )}
      </PSection>

      {list.past.length ? (
        <PSection title={t("patientApp.past")}>
          <PCard className="divide-y divide-pa-line p-0">
            {list.past.map((a) => (
              <div key={a.id} className="flex items-start justify-between gap-3 px-5 py-4">
                <div className="min-w-0">
                  <p className="text-[1.0625rem] font-semibold">{format.dateTime(a.startsAt, { day: "numeric", month: "long", year: "numeric", timeZone: tz })}</p>
                  <p className="break-words text-[0.9375rem] text-pa-ink-2">
                    {a.doctor ? `${a.doctor.fullName} · ${t(`specialties.${a.doctor.specialty}` as never)}` : a.branch.name}
                  </p>
                </div>
                <PChip tone={PAST_TONE[a.status] ?? "neutral"}>{t(`status.${a.status}` as never)}</PChip>
              </div>
            ))}
          </PCard>
        </PSection>
      ) : null}
      <PNote>{t("portal.appointments.bookingNote")}</PNote>
    </>
  );
}
