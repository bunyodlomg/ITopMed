import { IntentLink as Link } from "@/components/ui/intent-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Letterhead } from "@/components/letterhead";
import { PAPER_PREVIEW, PaperStyle, paperFrom } from "@/components/paper";
import { patientName } from "@/components/patients";
import { freeDay } from "@/components/free-visit";
import { freeVisitsOf } from "@/server/billing/rules";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { buttonClass } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { getLetterhead } from "@/server/clinic/branding";
import { canUseBranch } from "@/server/clinic/context";
import { withAppContext } from "@/server/db";
import { listDay } from "@/server/appointments/appointments";
import { instantToLocalDate, todayIn } from "@/server/scheduling/time";
import { queueEta, roundUp5 } from "@/lib/queue-eta";

/** Queue ticket for the patient: big number, doctor, room, time. No prices, no clinical data. */
export default async function TicketPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ w?: string }> }) {
  const { slug, id } = await params;
  const ctx = await requireClinic(slug, "queue.manage");
  const width = paperFrom((await searchParams).w ?? "80");
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const a = await withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, (tx) =>
    tx.appointment.findUnique({
      where: { id },
      select: {
        queueNumber: true,
        status: true,
        doctorProfileId: true,
        startsAt: true,
        checkedInAt: true,
        branchId: true,
        patientId: true,
        patient: { select: { lastName: true, firstName: true, middleName: true } },
        doctor: { select: { specialty: true, membership: { select: { user: { select: { fullName: true } } } } } },
        room: { select: { name: true } },
      },
    }),
  );
  if (!a || !canUseBranch(ctx, a.branchId)) notFound();
  const [t, format, head] = await Promise.all([getTranslations(), getFormatter(), getLetterhead(ctx)]);
  const tz = ctx.tenant.timezone;
  const free = (await freeVisitsOf(ctx, [a.patientId])).get(a.patientId)?.[0];
  const when = a.checkedInAt ?? a.startsAt;
  // About when the patient goes in (the doctor's queue right now); only while waiting today.
  const eta = a.status === "CHECKED_IN" && instantToLocalDate(when, tz) === todayIn(tz) ? queueEta(await listDay(ctx, todayIn(tz), { doctorProfileId: a.doctorProfileId }), new Date()).get(id) : undefined;

  return (
    <div className={`mx-auto space-y-4 print:max-w-none ${PAPER_PREVIEW[width]}`}>
      <PaperStyle width={width} />
      <AutoPrint />
      <div className="flex flex-wrap justify-end gap-2 print:hidden">
        {(["80", "58", "a4"] as const).map((w) => (
          <Link key={w} href={`?w=${w}`} className={buttonClass(w === width ? "primary" : "ghost", "sm")}>
            {t(`clinic.desk.paper.${w}`)}
          </Link>
        ))}
        <PrintButton label={t("clinic.desk.printTicket")} />
      </div>
      <article className="paper space-y-3 rounded-[24px] bg-surface p-5 text-center shadow-card print:rounded-none print:p-0 print:shadow-none">
        <Letterhead data={head} compact />
        <p className="text-[0.875rem] font-bold text-text-2">{t("clinic.desk.ticketTitle")}</p>
        <p className="text-[4.5rem] font-extrabold leading-none tracking-[-0.04em] tabular-nums">{a.queueNumber ?? "—"}</p>
        <div className="space-y-0.5 text-[0.875rem]">
          <p className="font-semibold">{patientName(a.patient)}</p>
          <p>
            {a.doctor.membership.user.fullName} · {t(`specialties.${a.doctor.specialty}` as never)}
          </p>
          {a.room ? <p>{t("clinic.desk.room", { name: a.room.name })}</p> : null}
          <p className="text-text-2">{format.dateTime(when, { dateStyle: "medium", timeStyle: "short", timeZone: tz })}</p>
        </div>
        {eta ? (
          <div className="rounded-[12px] border-2 border-text px-3 py-2">
            <p className="text-[0.8125rem]">{t("clinic.queue.ticketEta")}</p>
            <p className="text-[1.625rem] font-extrabold tabular-nums">≈ {format.dateTime(roundUp5(eta.at), { timeStyle: "short", timeZone: tz })}</p>
            <p className="text-[0.78125rem]">{t("clinic.queue.ticketAhead", { count: eta.ahead })}</p>
          </div>
        ) : null}
        {free ? <p className="text-[0.875rem] font-bold">{t("clinic.freeVisit.paper", { date: await freeDay(free.lastDay) })}</p> : null}
        <p className="border-t border-dashed border-border pt-2 text-[0.75rem] text-text-3">{t("clinic.desk.ticketHint")}</p>
      </article>
    </div>
  );
}
