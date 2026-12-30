import { notFound } from "next/navigation";
import { after } from "next/server";
import { explain } from "@/server/auth/explain";
import { labNames, nextVisitText, type Tr } from "@/server/papers/visit-values";
import { Moon, Sun, Sunrise, Sunset } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Letterhead } from "@/components/letterhead";
import { DeskPrintRefused, PaperStyle } from "@/components/paper";
import { formatBirthDate, patientName } from "@/components/patients";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { TabletFractionPicture } from "@/components/tablet-fraction";
import { rxDrugLabel } from "@/lib/rx";
import { courseTotal, SLOTS, slotsOf } from "@/lib/rx-schedule";
import { requireClinic } from "@/server/auth/guards";
import { getLetterhead } from "@/server/clinic/branding";
import { withAppContext } from "@/server/db";
import { prescriptionForPrint } from "@/server/emr/documents";
import { requestMeta } from "@/server/http";
import { keepPaperForPatient } from "@/server/papers/keep";
import { DomainError } from "@/server/tenancy/provisioning";

const SLOT_ICON = { morning: Sunrise, noon: Sun, evening: Sunset, bedtime: Moon } as const;
const exact = "[print-color-adjust:exact] [-webkit-print-color-adjust:exact]";

/**
 * Printable prescription (A4) on the clinic letterhead. For every medicine a small
 * table of the four times of the day (morning, noon, evening, bedtime) with the
 * dose drawn as the tablet piece and the hour in red, the course length and how
 * much to buy - patients read "1 tablet in the morning" correctly far more often
 * than "twice daily". Access follows the medical-record rules (care relationship,
 * audited); only ACTIVE prescriptions are printed. A paper prescription signed and
 * stamped by the doctor - not the national electronic prescription system.
 */
export default async function PrescriptionPrintPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ compact?: string }> }) {
  const [{ slug, id }, sp] = await Promise.all([params, searchParams]);
  // Compact: the same prescription in a small table (one line per medicine) to save paper.
  const compact = sp.compact === "1";
  const ctx = await requireClinic(slug);
  // The doctor (record access) or the desk (documents.print, once the bill is settled).
  if (!ctx.permissions.has("emr.read") && !ctx.permissions.has("documents.print")) notFound();
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  let data: Awaited<ReturnType<typeof prescriptionForPrint>>;
  const meta = await requestMeta();
  try {
    data = await prescriptionForPrint(ctx, id, meta);
  } catch (e) {
    if (e instanceof DomainError && e.code.startsWith("errors.deskPrint.")) return <DeskPrintRefused title={t("clinic.deskPrint.title")} message={t(e.code as never)} />;
    explain(slug, e);
    throw e;
  }
  // Printed: the patient's portal copy ("My papers", the QR on the paper), made after the response.
  after(() => keepPaperForPatient(ctx, { kind: "prescription", encounterId: id }, meta));
  const e = data.encounter;
  const items = e.prescriptions.filter((p) => p.status === "ACTIVE");
  // Lab tests ordered in this visit and not yet taken: highlighted so the patient does not skip them.
  const labsToTake = labNames(data, t as unknown as Tr);
  const next = nextVisitText(data, t as unknown as Tr);
  if (items.length === 0) notFound();
  const [head, doctor] = await Promise.all([
    getLetterhead(ctx),
    e.doctorProfileId
      ? withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, (tx) =>
          tx.doctorProfile.findUnique({ where: { id: e.doctorProfileId! }, select: { specialty: true, licenseNumber: true, contactPhone: true, membership: { select: { user: { select: { fullName: true } } } } } }),
        )
      : Promise.resolve(null),
  ]);
  const tz = ctx.tenant.timezone;
  const tabletWord = t("clinic.rx.tabletWord");

  return (
    <div className="mx-auto max-w-2xl space-y-4 print:max-w-none">
      <PaperStyle width="a4" />
      <AutoPrint />
      <div className="flex flex-wrap items-center justify-end gap-2 print:hidden">
        <nav aria-label={t("clinic.rx.sizeLabel")} className="inline-flex rounded-full bg-surface-2 p-1 text-[0.8125rem] font-medium">
          <Link href="?" replace aria-current={compact ? undefined : "page"} className={`rounded-full px-3 py-1.5 ${compact ? "text-text-2 hover:text-text" : "bg-surface text-text shadow-sm"}`}>
            {t("clinic.rx.sizeFull")}
          </Link>
          <Link href="?compact=1" replace aria-current={compact ? "page" : undefined} className={`rounded-full px-3 py-1.5 ${compact ? "bg-surface text-text shadow-sm" : "text-text-2 hover:text-text"}`}>
            {t("clinic.rx.sizeCompact")}
          </Link>
        </nav>
        <PrintButton label={t("clinic.rx.printNow")} editable />
      </div>
      <article className={`paper rounded-[16px] border border-border print:border-0 print:p-0 ${compact ? "space-y-3 p-5 text-[0.8125rem] print:space-y-1.5" : "space-y-5 p-7 text-[0.875rem] print:space-y-2.5"}`}>
        <Letterhead data={head} locationLabel={t("clinic.settings.locationQrLabel")} />

        <div className="flex items-end justify-between gap-4">
          <h1 className="text-[1.375rem] font-bold tracking-[0.12em]">{t("clinic.rx.paperTitle")}</h1>
          <p className="text-[0.875rem] font-medium">{format.dateTime(e.startedAt, { dateStyle: "long", timeZone: tz })}</p>
        </div>

        <dl className="grid grid-cols-[1fr_auto_auto] gap-x-6 gap-y-0.5 rounded-[10px] border border-[#cfd1d6] px-4 py-3 print:py-1.5">
          <dt className="text-[0.75rem] text-[#555a63]">{t("clinic.billing.patient")}</dt>
          <dt className="text-[0.75rem] text-[#555a63]">{t("clinic.patients.birthDate")}</dt>
          <dt className="text-[0.75rem] text-[#555a63]">{t("clinic.patients.mrn")}</dt>
          <dd className="text-[1rem] font-semibold">{patientName(e.patient)}</dd>
          <dd className="text-[0.9375rem]">{await formatBirthDate(e.patient.birthDate, e.patient.birthYearOnly)}</dd>
          <dd className="font-mono text-[0.9375rem]">{e.patient.mrn}</dd>
        </dl>

        {compact ? (
          <table className="w-full border-collapse text-left">
            <caption className="sr-only">{t("clinic.rx.tableTitle")}</caption>
            <thead>
              <tr className="border-b-2 border-[#cfd1d6] text-[0.71875rem] text-[#555a63]">
                <th scope="col" className="w-6 py-1 pr-1 font-semibold">№</th>
                <th scope="col" className="py-1 pr-2 font-semibold">{t("clinic.rx.colDrug")}</th>
                <th scope="col" className="py-1 pr-2 font-semibold">{t("clinic.rx.colDose")}</th>
                <th scope="col" className="py-1 pr-2 font-semibold">{t("clinic.rx.colTimes")}</th>
                <th scope="col" className="py-1 text-right font-semibold">{t("clinic.rx.course")}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((p, i) => {
                const slots = slotsOf(p.times);
                return (
                  <tr key={p.id} className="break-inside-avoid border-b border-[#cfd1d6] align-top">
                    <td className="py-1 pr-1 tabular-nums">{i + 1}.</td>
                    <td className="py-1 pr-2">
                      <span className="font-bold">{rxDrugLabel(p)}</span>
                      {p.instructions || p.route ? <span className="block text-[0.75rem] text-[#3d424a]">{[p.instructions, p.route].filter(Boolean).join(" · ")}</span> : null}
                    </td>
                    <td className="py-1 pr-2 font-semibold">{p.dose}</td>
                    <td className="py-1 pr-2">
                      {slots.length ? (
                        <span className="flex flex-wrap gap-1">
                          {slots.map((c) => (
                            <span key={c.time} data-intake-time className={`rounded-[4px] border border-danger px-1 font-bold tabular-nums text-danger ${exact}`}>
                              {c.time}
                            </span>
                          ))}
                        </span>
                      ) : (
                        p.frequency
                      )}
                    </td>
                    <td className="whitespace-nowrap py-1 text-right">{p.durationDays ? t("clinic.rx.days", { count: p.durationDays }) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
        <ol className="space-y-4 print:space-y-1.5">
          {items.map((p, i) => {
            const slots = slotsOf(p.times);
            const total = slots.length ? courseTotal(p.dose, slots.length, p.durationDays) : null;
            return (
              <li key={p.id} className="break-inside-avoid overflow-hidden rounded-[12px] border-2 border-[#cfd1d6]">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 bg-[#f3f4f6] px-4 py-2.5 print:py-1">
                  <p className="min-w-0 text-[1.03125rem] font-bold">
                    <span className="mr-2 tabular-nums">{i + 1}.</span>
                    {rxDrugLabel(p)}
                  </p>
                  {p.durationDays ? (
                    <p className="shrink-0 text-[0.9375rem] font-bold">
                      {t("clinic.rx.course")}: {t("clinic.rx.days", { count: p.durationDays })}
                      {total ? <span className="hidden font-normal text-[#3d424a] print:inline"> · {t("clinic.rx.total", { amount: total.amount, unit: total.unit || tabletWord })}</span> : null}
                    </p>
                  ) : null}
                </div>
                {slots.length ? (
                  <table className="w-full table-fixed border-collapse text-center">
                    <caption className="sr-only">{t("clinic.rx.tableTitle")}</caption>
                    <thead>
                      <tr>
                        {SLOTS.map((s) => {
                          const Icon = SLOT_ICON[s];
                          return (
                            <th key={s} scope="col" className="border-b border-r border-[#cfd1d6] px-1 py-1.5 text-[0.78125rem] font-semibold last:border-r-0 print:py-0.5">
                              <span className="inline-flex items-center gap-1">
                                <Icon aria-hidden className="size-4" />
                                {t(`clinic.rx.slot.${s}`)}
                              </span>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        {SLOTS.map((s) => {
                          const c = slots.find((x) => x.slot === s);
                          return (
                            <td key={s} className="border-r border-[#cfd1d6] px-1 py-2.5 align-middle last:border-r-0 print:py-1">
                              {c ? (
                                <span className="flex flex-col items-center gap-1 print:flex-row print:flex-wrap print:justify-center print:gap-x-1.5 print:gap-y-0.5">
                                  <span className="flex items-center gap-1.5 text-[0.9375rem] font-bold print:gap-1 print:text-[0.8125rem]">
                                    <TabletFractionPicture dose={p.dose} wholeToo />
                                    {p.dose}
                                  </span>
                                  <span data-intake-time className={`rounded-[6px] border-2 border-danger px-1.5 text-[0.875rem] font-bold tabular-nums text-danger print:px-1 print:text-[0.8125rem] ${exact}`}>
                                    {c.time}
                                  </span>
                                </span>
                              ) : (
                                <span className="text-[1.125rem] text-[#9a9ea6]" aria-label="—">
                                  —
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    </tbody>
                  </table>
                ) : (
                  <p className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-[0.9375rem]">
                    <TabletFractionPicture dose={p.dose} wholeToo />
                    <strong className="font-bold">{p.dose}</strong>
                    {p.frequency ? <span>· {p.frequency}</span> : null}
                  </p>
                )}
                {p.instructions || p.route || total ? (
                  <div className={`flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-[#cfd1d6] px-4 py-2 text-[0.875rem] print:py-0.5 ${p.instructions || p.route ? "" : "print:hidden"}`}>
                    <span className="min-w-0 font-semibold">{[p.instructions, p.route].filter(Boolean).join(" · ")}</span>
                    {total ? <span className={`shrink-0 text-[#3d424a] ${p.durationDays ? "print:hidden" : ""}`}>{t("clinic.rx.total", { amount: total.amount, unit: total.unit || tabletWord })}</span> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
        )}

        {labsToTake.length > 0 ? (
          <section className="break-inside-avoid space-y-1">
            <p className="font-semibold">{t("clinic.rx.labsToTake")}</p>
            <ul className="space-y-1">
              {labsToTake.map((name) => (
                <li key={name} data-highlight className={`border-l-4 border-warning bg-warning-soft px-2 py-0.5 font-semibold ${exact}`}>
                  {name}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {next ? (
          <p className="break-inside-avoid font-semibold">
            {t("clinic.rx.nextVisitLine")} {next}
          </p>
        ) : null}

        <footer className={`break-inside-avoid pt-2 print:space-y-2 print:pt-0 ${compact ? "space-y-2" : "space-y-5"}`}>
          <p className="text-[0.90625rem]">
            <span className="text-[#555a63]">{t("clinic.rx.doctor")}: </span>
            <span className="font-semibold">{doctor?.membership.user.fullName ?? "—"}</span>
            {doctor ? <span className="text-[#555a63]"> · {t(`specialties.${doctor.specialty}` as never)}</span> : null}
            {doctor?.licenseNumber ? <span className="text-[#555a63]"> · {t("clinic.rx.license")} {doctor.licenseNumber}</span> : null}
          </p>
          <div className="flex flex-wrap items-end justify-between gap-6 text-[0.84375rem]">
            <span>
              {t("clinic.rx.signature")}: <span className="inline-block w-48 border-b border-[#111214]" />
            </span>
            <span className="grid size-20 print:size-16 place-items-center rounded-full border border-dashed border-[#9a9ea6] text-[0.75rem] text-[#6b7079]">{t("clinic.rx.stamp")}</span>
          </div>
          <p className="text-[0.71875rem] text-[#6b7079]">{t("clinic.rx.notElectronic")}</p>
        </footer>
      </article>
    </div>
  );
}
