import { Wallet } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { PCard, PChip, PEmpty, PNote, PTitle } from "@/components/patient/ui";
import { listMyInvoices } from "@/server/portal/data";
import { requirePatient } from "@/server/portal/guards";

/** Payments: per visit the total and whether anything is left to pay; what it was for folds open. */
export default async function PortalInvoicesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await requirePatient(slug);
  const [t, format, money, invoices] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter(), listMyInvoices(p)]);
  const tz = p.tenant.timezone;
  return (
    <>
      <PTitle back={{ href: `/p/${p.tenant.slug}`, label: t("patientApp.back") }} title={t("portal.invoices.title")} />
      {invoices.length === 0 ? (
        <PEmpty icon={<Wallet aria-hidden />} text={t("portal.invoices.none")} />
      ) : (
        <div className="space-y-3">
          {invoices.map((inv) => {
            const due = inv.status === "VOID" ? 0n : inv.totalMinor - inv.paidMinor;
            return (
              <PCard key={inv.id} className="space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-[0.9375rem] text-pa-ink-2">{inv.issuedAt ? format.dateTime(inv.issuedAt, { day: "numeric", month: "long", year: "numeric", timeZone: tz }) : inv.branch.name}</p>
                    <p className="text-[1.5rem] font-bold tabular-nums">{money(inv.totalMinor, inv.currency)}</p>
                  </div>
                  {inv.status === "VOID" ? (
                    <PChip tone="neutral">{t("status.VOID")}</PChip>
                  ) : inv.totalMinor === 0n ? (
                    <PChip tone="success">{t("patientApp.free")}</PChip>
                  ) : due > 0n ? (
                    <PChip tone="danger">{t("patientApp.left", { amount: money(due, inv.currency) })}</PChip>
                  ) : (
                    <PChip tone="success">{t("patientApp.paid")}</PChip>
                  )}
                </div>
                <details className="group">
                  <summary className="flex min-h-11 cursor-pointer list-none items-center text-[1rem] font-semibold text-pa-brand [&::-webkit-details-marker]:hidden">{t("patientApp.details")}</summary>
                  <ul className="mt-1 space-y-2 text-[1rem]">
                    {inv.lines.map((l) => (
                      <li key={l.id} className="flex justify-between gap-3">
                        <span className="min-w-0 break-words">
                          {l.description}
                          {l.quantity > 1 ? <span className="text-pa-ink-3"> × {l.quantity}</span> : null}
                        </span>
                        <span className="text-right tabular-nums">{money(l.totalMinor, inv.currency)}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              </PCard>
            );
          })}
        </div>
      )}
      <PNote>{t("portal.invoices.payNote")}</PNote>
    </>
  );
}
