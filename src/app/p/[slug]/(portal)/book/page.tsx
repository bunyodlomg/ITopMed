import { CalendarPlus, Stethoscope } from "lucide-react";
import Link from "next/link";
import { getFormatter, getTranslations } from "next-intl/server";
import { PButtonLink, PCard, PEmpty, PLinkCard, PNote, PTitle, pButtonClass } from "@/components/patient/ui";
import { PSubmit } from "@/components/patient/submit";
import { Form } from "@/components/ui/form";
import { Alert, cx } from "@/components/ui/primitives";
import { DomainError } from "@/server/errors";
import { availableDays, bookableDoctors } from "@/server/portal/booking";
import { requirePatient } from "@/server/portal/guards";
import { portalBookAction } from "../../../../portal-actions";

const UUID = /^[0-9a-f-]{36}$/;

/** Online booking in three steps: doctor → day and time → confirm. Big buttons, one step per screen. */
export default async function PortalBookPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ doctor?: string; from?: string; slot?: string }> }) {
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
  const here = `${base}?doctor=${doctorId}${sp.from ? `&from=${sp.from}` : ""}`;

  if (slot && !full) {
    // Step 3: one card, the chosen time in large type, one button.
    return (
      <>
        <PTitle back={{ href: here, label: t("patientApp.back") }} title={t("portal.book.confirmTitle")} />
        <PCard className="space-y-4">
          <div>
            <p className="text-[1.125rem] font-semibold first-letter:uppercase">{day(data.days.find((d) => d.slots.includes(slot))!.date)}</p>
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

  // Step 2: the free times, day by day, as big buttons.
  return (
    <>
      <PTitle back={{ href: base, label: t("portal.book.otherDoctor") }} title={data.doctor.fullName} subtitle={t(`specialties.${data.doctor.specialty}` as never)} />
      {full ? <Alert tone="warning">{t("errors.bookingTooMany")}</Alert> : null}
      {data.days.length === 0 ? <PEmpty icon={<CalendarPlus aria-hidden />} text={t("portal.book.noSlots")} /> : null}
      {data.days.map((d) => (
        <PCard key={d.date} className="space-y-3">
          <h2 className="text-[1.125rem] font-bold first-letter:uppercase">{day(d.date)}</h2>
          <div className="grid grid-cols-3 gap-2">
            {d.slots.map((s) => (
              <Link
                key={s}
                href={`${here}&slot=${encodeURIComponent(s)}`}
                aria-disabled={full ? "true" : undefined}
                className={cx("grid min-h-14 place-items-center rounded-[16px] bg-pa-brand-soft text-[1.1875rem] font-bold tabular-nums text-pa-brand active:scale-[0.98]", full && "pointer-events-none opacity-50")}
              >
                {time(s)}
              </Link>
            ))}
          </div>
        </PCard>
      ))}
      {data.next ? (
        <PButtonLink href={`${base}?doctor=${doctorId}&from=${data.next}`} variant="soft">
          {t("portal.book.later")}
        </PButtonLink>
      ) : null}
      <PNote>{t("portal.book.rules", { days: data.rules.days, active: data.rules.activeCount, max: data.rules.maxActive })}</PNote>
    </>
  );
}
