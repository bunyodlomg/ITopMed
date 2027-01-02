import { IntentLink as Link } from "@/components/ui/intent-link";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { MoneyReceipt } from "@/components/money-receipt";
import { PAPER_PREVIEW, PaperStyle, paperFrom } from "@/components/paper";
import { patientName } from "@/components/patients";
import { freeDay } from "@/components/free-visit";
import { freeVisitsOf } from "@/server/billing/rules";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { buttonClass } from "@/components/ui/primitives";
import { paidEarlier } from "@/lib/receipt";
import { requireClinic } from "@/server/auth/guards";
import { getLetterhead } from "@/server/clinic/branding";
import { patientAccount } from "@/server/reception/desk";

/**
 * One receipt for everything the patient paid today at the cashier (all
 * services from the desk, the doctor, the lab), plus what is still owed.
 * NOT a fiscal receipt. Services and amounts only - no clinical content.
 */
export default async function CheckoutReceiptPage({ params, searchParams }: { params: Promise<{ slug: string; patientId: string }>; searchParams: Promise<{ w?: string }> }) {
  const { slug, patientId } = await params;
  const width = paperFrom((await searchParams).w);
  const ctx = await requireClinic(slug, "billing.read");
  const account = await patientAccount(ctx, patientId);
  if (!account || account.paidToday.length === 0) notFound();
  const [t, format, money, head] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter(), getLetterhead(ctx)]);
  const paid = account.paidToday.reduce((s, p) => s + p.amountMinor, 0n);
  const free = (await freeVisitsOf(ctx, [account.patient.id])).get(account.patient.id)?.[0];
  const byMethod = new Map<string, bigint>();
  for (const p of account.paidToday) byMethod.set(p.method, (byMethod.get(p.method) ?? 0n) + p.amountMinor);
  const total = account.paidTodayLines.reduce((s, l) => s + l.totalMinor, 0n);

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
        money={(minor) => money(minor, account.currency)}
        data={{
          title: t("clinic.checkout.receiptTitle"),
          patient: patientName(account.patient),
          mrn: account.patient.mrn,
          at: format.dateTime(account.paidToday.at(-1)!.receivedAt, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.tenant.timezone }),
          lines: account.paidTodayLines.map((l) => ({ id: l.id, name: l.description, quantity: l.quantity, unitMinor: (l.totalMinor + l.discountMinor) / BigInt(l.quantity), discountMinor: l.discountMinor, totalMinor: l.totalMinor })),
          totalMinor: total,
          earlierMinor: paidEarlier(account),
          paidMinor: paid,
          payments: [...byMethod].map(([m, amountMinor]) => ({ label: t(`paymentMethod.${m}` as never), amountMinor })),
          owedMinor: account.owedMinor,
          freeUntil: free ? await freeDay(free.lastDay) : undefined,
          toReturn: account.creditMinor > 0n ? { label: t("credit.toReturn"), amountMinor: account.creditMinor } : undefined,
        }}
      />
    </div>
  );
}
