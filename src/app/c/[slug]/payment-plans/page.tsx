import { CalendarClock } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { FinanceNav } from "@/components/finance-nav";
import { moneyFormatter } from "@/components/money";
import { patientName } from "@/components/patients";
import { Form, SubmitButton, TextField } from "@/components/ui/form";
import { Badge, ButtonLink, Card, CardBody, CardHeader, EmptyState, PageHeader, type Tone } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { mrnOf } from "@/server/patients/patients";
import { listPaymentPlans, type PartStatus } from "@/server/billing/payment-plans";
import { addMonths } from "@/server/billing/split-debt";
import { todayIn } from "@/server/scheduling/time";
import { paymentPlanAction } from "../../../inpatient-actions";

const TONE: Record<PartStatus, Tone> = { PAID: "success", PARTLY: "accent", OVERDUE: "danger", DUE_TODAY: "warning", WAITING: "neutral" };

/** Debts agreed to be paid in parts: overdue ones first. Money itself is taken at the cashier. */
export default async function PaymentPlansPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ patient?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "billing.read");
  const [t, format, money, sp, plans] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter(), searchParams, listPaymentPlans(ctx)]);
  const mrn = await mrnOf(ctx, sp.patient);
  const takes = ctx.permissions.has("billing.payment");
  const day = (d: string) => format.dateTime(new Date(`${d}T00:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });

  return (
    <div className="space-y-6">
      <div>
        <FinanceNav ctx={ctx} active="payment-plans" />
        <PageHeader title={t("paymentPlan.title")} description={t("paymentPlan.subtitle")} count={plans.length} />
      </div>
      {takes ? (
        <Card>
          <CardHeader title={t("paymentPlan.newTitle")} description={t("paymentPlan.newHint")} />
          <CardBody>
            <Form action={paymentPlanAction}>
              <input type="hidden" name="$slug" value={ctx.tenant.slug} />
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <TextField name="mrn" label={t("inpatient.mrn")} hint={t("inpatient.mrnHint")} defaultValue={mrn} autoComplete="off" required />
                <TextField name="parts" label={t("paymentPlan.parts")} hint={t("paymentPlan.partsHint")} inputMode="numeric" defaultValue="3" required />
                <TextField name="firstDue" type="date" label={t("paymentPlan.firstDue")} defaultValue={addMonths(todayIn(ctx.tenant.timezone), 1)} required />
                <TextField name="downPayment" label={t("paymentPlan.down")} inputMode="numeric" optionalLabel={t("common.optional")} />
              </div>
              <SubmitButton>{t("paymentPlan.create")}</SubmitButton>
            </Form>
          </CardBody>
        </Card>
      ) : null}
      {plans.length === 0 ? (
        <Card><EmptyState icon={<CalendarClock className="size-6" />} title={t("paymentPlan.empty")} /></Card>
      ) : null}
      {plans.map((p) => (
        <Card key={p.id}>
          <CardHeader
            title={<Link href={`/c/${ctx.tenant.slug}/patients/${p.patient.id}`} className="hover:text-accent">{patientName(p.patient)}</Link>}
            description={[p.patient.mrn, p.patient.phone].filter(Boolean).join(" · ")}
            action={p.overdueMinor > 0n ? <Badge chip tone="danger">{t("paymentPlan.overdue", { amount: money(p.overdueMinor, p.currency) })}</Badge> : p.leftMinor === 0n ? <Badge chip tone="success">{t("paymentPlan.status.PAID")}</Badge> : undefined}
          />
          <CardBody className="space-y-4">
            <p className="text-[0.875rem] text-text-2">{t("paymentPlan.leftOf", { left: money(p.leftMinor, p.currency), total: money(p.totalMinor, p.currency) })}</p>
            <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {p.parts.map((x) => (
                <li key={x.seq} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius-tile)] border border-border bg-surface-2 px-3 py-2 text-[0.875rem]">
                  <span className="min-w-0">
                    <span className="block text-[0.78125rem] text-text-2">{x.seq}. {day(x.dueOn)}</span>
                    <span className="block font-semibold tabular-nums">{money(x.amountMinor, p.currency)}</span>
                  </span>
                  <Badge tone={TONE[x.status]}>{t(`paymentPlan.status.${x.status}` as never)}</Badge>
                </li>
              ))}
            </ol>
            {takes ? (
              <div className="flex flex-wrap items-start gap-3">
                {p.leftMinor > 0n ? <ButtonLink href={`/c/${ctx.tenant.slug}/checkout?patient=${p.patient.id}`} size="sm">{t("clinic.checkout.openCheckout")}</ButtonLink> : null}
                <Form action={paymentPlanAction} className="space-y-2">
                  <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                  <input type="hidden" name="op" value="close" />
                  <input type="hidden" name="planId" value={p.id} />
                  <SubmitButton size="sm" variant="secondary">{t("paymentPlan.close")}</SubmitButton>
                </Form>
              </div>
            ) : null}
          </CardBody>
        </Card>
      ))}
    </div>
  );
}
