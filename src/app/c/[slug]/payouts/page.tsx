import { HandCoins } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { FinanceNav } from "@/components/finance-nav";
import { moneyFormatter } from "@/components/money";
import { Form, SelectField, SubmitButton, TextField } from "@/components/ui/form";
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader, Table, Td, Th } from "@/components/ui/primitives";
import { FilterChips } from "@/components/ui/toolbar";
import { requireClinic } from "@/server/auth/guards";
import { isMonth, monthPayouts } from "@/server/billing/payouts";
import { addMonths } from "@/server/billing/split-debt";
import { listOperationalBranches } from "@/server/clinic/context";
import { todayIn } from "@/server/scheduling/time";
import { payoutAction } from "../../../billing-actions";

/** Who earned what in a month, what was paid out and what is left. */
export default async function PayoutsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ month?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "finance.manage");
  const sp = await searchParams;
  const today = todayIn(ctx.tenant.timezone);
  const thisMonth = `${today.slice(0, 7)}-01`;
  // Salaries are usually paid for the month that has ended; the last six are one click away.
  const months = Array.from({ length: 6 }, (_, i) => addMonths(thisMonth, -i).slice(0, 7));
  const month = isMonth(sp.month) ? sp.month : months[0]!;
  const [t, format, money, { rows, staff }, branches] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter(), monthPayouts(ctx, month), listOperationalBranches(ctx)]);
  const name = (m: string) => format.dateTime(new Date(`${m}-01T00:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" });
  const base = `/c/${ctx.tenant.slug}/payouts`;

  return (
    <div className="space-y-6">
      <div>
        <FinanceNav ctx={ctx} active="payouts" />
        <PageHeader title={t("payouts.title")} description={t("payouts.subtitle")} />
      </div>
      <FilterChips label={t("payouts.month")} chips={months.map((m) => ({ label: name(m), href: `${base}?month=${m}`, active: m === month }))} />
      <Card className="overflow-hidden">
        <CardHeader title={name(month)} description={t("payouts.tableHint")} />
        {rows.length === 0 ? (
          <EmptyState icon={<HandCoins className="size-6" />} title={t("payouts.empty")} />
        ) : (
          <Table caption={name(month)}>
            <thead>
              <tr>
                <Th>{t("payouts.person")}</Th>
                <Th className="text-right">{t("payouts.received")}</Th>
                <Th className="text-right">{t("payouts.share")}</Th>
                <Th className="text-right">{t("payouts.paid")}</Th>
                <Th className="text-right">{t("payouts.left")}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.membershipId}-${r.currency}`}>
                  <Td className="font-medium">{r.name}</Td>
                  <Td label={t("payouts.received")} className="text-right tabular-nums">{r.net === null ? "—" : money(r.net, r.currency)}</Td>
                  <Td label={t("payouts.share")} className="text-right tabular-nums">
                    {r.share === null ? (r.net === null ? "—" : t("clinic.reports.noPercent")) : <>{money(r.share, r.currency)} <span className="whitespace-nowrap text-text-3">({r.percent}%)</span></>}
                  </Td>
                  <Td label={t("payouts.paid")} className="text-right tabular-nums">{money(r.paid, r.currency)}</Td>
                  <Td label={t("payouts.left")} className="text-right font-semibold tabular-nums">
                    {r.left === null ? "—" : r.left < 0n ? <Badge tone="warning">{t("payouts.over", { amount: money(-r.left, r.currency) })}</Badge> : money(r.left, r.currency)}
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      <Card>
        <CardHeader title={t("payouts.newTitle", { month: name(month) })} description={t("payouts.newHint")} />
        <CardBody>
          <Form action={payoutAction}>
            <input type="hidden" name="$slug" value={ctx.tenant.slug} />
            <input type="hidden" name="month" value={month} />
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <SelectField name="staffId" label={t("payouts.person")} options={[{ value: "", label: "—" }, ...staff.map((p) => ({ value: p.id, label: p.name }))]} />
              <TextField name="amount" label={`${t("payouts.amount")} (${ctx.tenant.currency})`} inputMode="decimal" autoComplete="off" required />
              <TextField name="spentOn" type="date" label={t("payouts.date")} defaultValue={today} required />
              {branches.length > 1 ? <SelectField name="branchId" label={t("clinic.expenses.branch")} options={[{ value: "", label: t("clinic.expenses.allBranches") }, ...branches.map((b) => ({ value: b.id, label: b.name }))]} /> : null}
              <TextField name="description" label={t("clinic.expenses.description")} optionalLabel={t("common.optional")} autoComplete="off" />
            </div>
            <SubmitButton>{t("payouts.save")}</SubmitButton>
          </Form>
        </CardBody>
      </Card>
    </div>
  );
}
