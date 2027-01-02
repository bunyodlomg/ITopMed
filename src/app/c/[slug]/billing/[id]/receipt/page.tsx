import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { patientName } from "@/components/patients";
import { freeDay } from "@/components/free-visit";
import { freeVisitsOf } from "@/server/billing/rules";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { MoneyReceipt } from "@/components/money-receipt";
import { PAPER_PREVIEW, PaperStyle, paperFrom } from "@/components/paper";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { buttonClass } from "@/components/ui/primitives";
import { getLetterhead } from "@/server/clinic/branding";
import { requireClinic } from "@/server/auth/guards";
import { getInvoice } from "@/server/billing/billing";

/**
 * Printable payment receipt (58 mm roll first; also 80 mm and A4). Clearly marked as NOT a
 * fiscal receipt: fiscal (OFD) integration is an external dependency.
 * Contains no clinical information — services and amounts only.
 */
export default async function ReceiptPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ w?: string }> }) {
  const { slug, id } = await params;
  const width = paperFrom((await searchParams).w);
  const ctx = await requireClinic(slug, "billing.read");
  const inv = await getInvoice(ctx, id);
  if (!inv || inv.status === "DRAFT") notFound();
  const [t, format, money] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter()]);
  const head = await getLetterhead(ctx);
  const when = (d: Date) => format.dateTime(d, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.tenant.timezone });
  const payments = inv.payments.filter((p) => p.amountMinor > p.refundedMinor);
  const lastPaid = payments.reduce<Date | null>((d, p) => (!d || p.receivedAt > d ? p.receivedAt : d), null);
  const left = inv.totalMinor - inv.paidMinor;
  const free = (await freeVisitsOf(ctx, [inv.patient.id])).get(inv.patient.id)?.find((f) => inv.lines.some((l) => l.serviceId === f.serviceId));

  return (
    <div className={`mx-auto space-y-4 print:max-w-none ${width === "a4" ? "max-w-md" : PAPER_PREVIEW[width]}`}>
      <PaperStyle width={width} />
      <AutoPrint />
      <div className="flex flex-wrap justify-end gap-2 print:hidden">
        {(["58", "80", "a4"] as const).map((w) => (
          <Link key={w} href={`?w=${w}`} className={buttonClass(w === width ? "primary" : "ghost", "sm")}>
            {t(`clinic.desk.paper.${w}`)}
          </Link>
        ))}
        <PrintButton label={t("clinic.billing.printReceipt")} />
      </div>
      <MoneyReceipt
        head={head}
        width={width}
        money={(minor) => money(minor, inv.currency)}
        data={{
          title: t("clinic.billing.receiptTitle"),
          number: inv.number,
          patient: patientName(inv.patient),
          mrn: inv.patient.mrn,
          at: when(lastPaid ?? inv.issuedAt ?? inv.createdAt),
          lines: inv.lines.map((l) => ({ id: l.id, name: l.description, quantity: l.quantity, unitMinor: l.unitPriceMinor, discountMinor: l.discountMinor, totalMinor: l.unitPriceMinor * BigInt(l.quantity) - l.discountMinor })),
          totalMinor: inv.totalMinor,
          paidMinor: inv.paidMinor,
          // Several payments: each with its own day and time.
          payments: payments.map((p) => ({ label: payments.length > 1 ? `${t(`paymentMethod.${p.method}`)} · ${when(p.receivedAt)}` : t(`paymentMethod.${p.method}`), amountMinor: p.amountMinor - p.refundedMinor })),
          owedMinor: left > 0n ? left : 0n,
          freeUntil: free ? await freeDay(free.lastDay) : undefined,
          toReturn: left < 0n ? { label: t("credit.toReturn"), amountMinor: -left } : undefined,
        }}
      />
    </div>
  );
}
