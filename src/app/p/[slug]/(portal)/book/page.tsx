import { CalendarPlus, ChevronLeft, ChevronRight, Stethoscope } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { PButtonLink, PCard, PEmpty, PLinkCard, PNote, PTitle, pButtonClass } from "@/components/patient/ui";
import { PSubmit } from "@/components/patient/submit";
import { Form } from "@/components/ui/form";
import { Alert, cx } from "@/components/ui/primitives";
import { groupByDayPart } from "@/lib/day-parts";
import { DomainError } from "@/server/errors";
import { availableDays, bookableDoctors } from "@/server/portal/booking";
import { requirePatient } from "@/server/portal/guards";
import { portalBookAction } from "../../../../portal-actions";

const UUID = /^[0-9a-f-]{36}$/;

/** Online booking in three steps: doctor → day and time → confirm. Big buttons, one step per screen. */
export default async function PortalBookPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ doctor?: string; from?: string; day?: string; slot?: string }> }) {
  const { slug } = await params;
  const p = await requirePatient(slug);
  const sp = await searchParams;
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const home = `/p/${p.tenant.slug}`;
  const base = `${home}/book`;
  const tz = p.tenant.timezone;
  const doctors = await bookableDoctors(p);

  if (doctors.length === 0) {
    return (
      <>
        <PTitle back={{ href: home, label: t("patientApp.back") }} title={t("portal.book.title")} />
        <PEmpty icon={<CalendarPlus aria-hidden />} text={t("portal.book.unavailable")} />
      </>
    );
  }

  const doctorId = sp.doctor && UUID.test(sp.doctor) ? sp.doctor : null;
  if (!doctorId) {
    return (
      <>
        <PTitle back={{ href: home, label: t("patientApp.back") }} title={t("portal.book.title")} subtitle={t("portal.book.chooseDoctor")} />
        <div className="space-y-3">
          {doctors.map((d) => (
            <PLinkCard key={d.id} href={`${base}?doctor=${d.id}`}>
              <div className="flex items-center gap-3">
                <span className="grid size-12 shrink-0 place-items-center rounded-full bg-pa-brand-soft text-pa-brand">
                  <Stethoscope aria-hidden className="size-6" />
                </span>
                <span className="min-w-0">
                  <span className="block break-words text-[1.125rem] font-semibold">{d.fullName}</span>
                  <span className="block text-[0.9375rem] text-pa-ink-2">{t(`specialties.${d.specialty}` as never)}</span>
                </span>
              </div>
            </PLinkCard>
          ))}
        </div>
      </>
    );
  }

  const data = await availableDays(p, doctorId, { from: sp.from }).catch((e) => {
    if (e instanceof DomainError) return null;
    throw e;
  });
  if (!data) {
    return (
      <>
        <PTitle back={{ href: base, label: t("portal.book.otherDoctor") }} title={t("portal.book.title")} />
        <Alert tone="warning">{t("errors.doctorUnavailable")}</Alert>
        <PButtonLink href={base} variant="soft">{t("portal.book.otherDoctor")}</PButtonLink>
      </>
    );
  }
  const time = (iso: string) => format.dateTime(new Date(iso), { hour: "2-digit", minute: "2-digit", timeZone: tz });
  const day = (d: string) => format.dateTime(new Date(`${d}T12:00:00Z`), { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const full = data.rules.activeCount >= data.rules.maxActive;
  const slot = sp.slot && data.days.some((d) => d.slots.includes(sp.slot!)) ? sp.slot : null;
  // One day is open at a time: the chosen one, else the nearest day with a free time.
  const open = data.days.find((d) => (slot ? d.slots.includes(slot) : d.date === sp.day)) ?? data.days[0];
  const week = `${base}?doctor=${doctorId}${sp.from ? `&from=${encodeURIComponent(sp.from)}` : ""}`;
  const here = open ? `${week}&day=${open.date}` : week;

  if (slot && !full) {
    // Step 3: one card, the chosen time in large type, one button.
    return (
      <>
        <PTitle back={{ href: here, label: t("patientApp.back") }} title={t("portal.book.confirmTitle")} />
        <PCard className="space-y-4">
          <div>
            <p className="text-[1.125rem] font-semibold first-letter:uppercase">{day(open!.date)}</p>
            <p className="text-[2.75rem] font-extrabold leading-none tracking-[-0.03em] tabular-nums">{time(slot)}</p>
          </div>
          <p className="text-[1.0625rem]">
            <span className="font-semibold">{data.doctor.fullName}</span>
            <span className="block text-pa-ink-2">{t(`specialties.${data.doctor.specialty}` as never)}</span>
          </p>
          <Form action={portalBookAction} className="space-y-3">
            <input type="hidden" name="$slug" value={p.tenant.slug} />
            <input type="hidden" name="doctorId" value={doctorId} />
            <input type="hidden" name="startsAt" value={slot} />
            <PSubmit>
              {t("portal.book.confirm")}
            </PSubmit>
            <Link href={here} className={pButtonClass("quiet")}>
              {t("common.cancel")}
            </Link>
          </Form>
        </PCard>
      </>
    );
  }

  // Step 2: a row of days on top, below it the free times of the open day only.
  const short = (d: string, opts: "weekday" | "day") => format.dateTime(new Date(`${d}T12:00:00Z`), opts === "weekday" ? { weekday: "short", timeZone: "UTC" } : { day: "numeric", timeZone: "UTC" });
  const pager = "inline-flex min-h-11 items-center gap-1 rounded-full text-[1rem] font-semibold text-pa-brand";
  const otherDays = sp.from || data.next ? (
    <div className="flex flex-wrap items-center justify-between gap-x-4">
      {sp.from ? (
        <Link href={`${base}?doctor=${doctorId}`} replace className={pager}>
          <ChevronLeft aria-hidden className="size-5" />
          {t("portal.book.nearest")}
        </Link>
      ) : null}
      {data.next ? (
        <Link href={`${base}?doctor=${doctorId}&from=${data.next}`} replace className={cx(pager, "ml-auto")}>
          {t("portal.book.later")}
          <ChevronRight aria-hidden className="size-5" />
        </Link>
      ) : null}
    </div>
  ) : null;
  return (
    <>
      <PTitle back={{ href: base, label: t("portal.book.otherDoctor") }} title={data.doctor.fullName} subtitle={t(`specialties.${data.doctor.specialty}` as never)} />
      {full ? <Alert tone="warning">{t("errors.bookingTooMany")}</Alert> : null}
      {open ? (
        <PCard className="space-y-4 p-4">
          <nav aria-label={t("portal.book.chooseDay")} className="grid grid-cols-7 gap-1">
            {data.days.map((d) => {
              const on = d.date === open.date;
              return (
                <Link
                  key={d.date}
                  href={`${week}&day=${d.date}`}
                  replace
                  scroll={false}
                  aria-label={day(d.date)}
                  aria-current={on ? "date" : undefined}
                  className={cx("flex min-h-16 min-w-0 flex-col items-center justify-center gap-0.5 rounded-[14px] active:scale-[0.98]", on ? "bg-pa-brand-solid text-pa-on-brand" : "text-pa-ink")}
                >
                  <span className={cx("text-[0.75rem] font-medium first-letter:uppercase", !on && "text-pa-ink-2")}>{short(d.date, "weekday")}</span>
                  <span className="text-[1.125rem] font-bold leading-tight tabular-nums">{short(d.date, "day")}</span>
                </Link>
              );
            })}
          </nav>
          {otherDays}
          <h2 className="border-t border-pa-line pt-4 text-[1.125rem] font-bold first-letter:uppercase">{day(open.date)}</h2>
          {groupByDayPart(open.slots, tz).map((g) => (
            <section key={g.part} className="space-y-2">
              <h3 className="text-[0.9375rem] font-medium text-pa-ink-2">{t(`portal.book.part.${g.part}`)}</h3>
              <div className="grid grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-2">
                {g.slots.map((s) => {
                  const cls = "grid min-h-11 min-w-0 place-items-center rounded-[12px] bg-pa-brand-soft text-[1rem] font-semibold tabular-nums text-pa-brand";
                  return full ? (
                    <span key={s} className={cx(cls, "opacity-50")}>
                      {time(s)}
                    </span>
                  ) : (
                    <Link key={s} href={`${here}&slot=${encodeURIComponent(s)}`} className={cx(cls, "active:scale-[0.98]")}>
                      {time(s)}
                    </Link>
                  );
                })}
              </div>
            </section>
          ))}
        </PCard>
      ) : (
        <PEmpty icon={<CalendarPlus aria-hidden />} text={t("portal.book.noSlots")} action={otherDays} />
      )}
      <PNote>{t("portal.book.rules", { days: data.rules.days, active: data.rules.activeCount, max: data.rules.maxActive })}</PNote>
    </>
  );
}
