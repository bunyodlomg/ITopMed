import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { Form, SubmitButton, TextField } from "@/components/ui/form";
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader, STATUS_TONE, Table, Td, Th } from "@/components/ui/primitives";
import { PageTabs, activeTab } from "@/components/ui/toolbar";
import { requirePlatform } from "@/server/auth/guards";
import { billingOverview } from "@/server/platform/billing";
import { minorToDecimalString } from "@/lib/money";
import { localizedName } from "@/lib/localized";
import { listPlans } from "@/server/platform/plans";
import { billingSettingsAction, planSettingsAction, runBillingNowAction } from "../../actions";

const TABS = ["balances", "plans", "rules"] as const;

/** ITop Med's own billing of clinics: rules, the monthly run, and every clinic's balance. */
export default async function BillingPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const tab = activeTab((await searchParams).tab, TABS);
  const p = await requirePlatform("subscriptions.manage");
  const [t, format, locale, money, o, plans] = await Promise.all([getTranslations(), getFormatter(), getLocale(), moneyFormatter(), billingOverview(p), listPlans(p)]);
  const rows = o.rows.filter((r) => r.balance).sort((a, b) => Number((b.balance?.debtMinor ?? 0n) - (a.balance?.debtMinor ?? 0n)));

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6">
      <PageHeader title={t("admin.billing.title")} description={t("admin.billing.subtitle")} />

      <PageTabs label={t("common.pageParts")} active={tab} path="/admin/billing" tabs={TABS.map((k) => ({ key: k, label: t(`admin.billing.tabs.${k}`) }))} />
      {tab === "balances" ? (
      <Card className="overflow-hidden">
        <CardHeader title={t("admin.billing.balances")} />
        {rows.length === 0 ? (
          <EmptyState title={t("admin.billing.noInvoices")} />
        ) : (
          <Table caption={t("admin.billing.balances")}>
            <thead>
              <tr>
                <Th>{t("admin.clinics.colName")}</Th>
                <Th className="text-right">{t("admin.billing.invoiced")}</Th>
                <Th className="text-right">{t("admin.billing.paid")}</Th>
                <Th className="text-right">{t("admin.control.debt")}</Th>
                <Th className="text-right">{t("admin.control.overdueDays")}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const b = r.balance!;
                return (
                  <tr key={r.tenant.id}>
                    <Td>
                      <Link href={`/admin/clinics/${r.tenant.id}?tab=money`} className="font-medium hover:text-accent">
                        {r.tenant.name}
                      </Link>
                      <span className="mt-1 block">
                        <Badge tone={STATUS_TONE[r.tenant.status]}>{t(`status.${r.tenant.status}`)}</Badge>
                      </span>
                    </Td>
                    <Td label={t("admin.billing.invoiced")} className="text-right tabular-nums">{money(b.invoicedMinor, b.currency)}</Td>
                    <Td label={t("admin.billing.paid")} className="text-right tabular-nums">{money(b.paidMinor, b.currency)}</Td>
                    <Td label={t("admin.control.debt")} className="text-right tabular-nums">{b.debtMinor > 0n ? money(b.debtMinor, b.currency) : "—"}</Td>
                    <Td label={t("admin.control.overdueDays")} className="text-right tabular-nums">
                      {b.overdueDays > 0 ? <Badge tone={b.overdueDays > o.settings.suspendAfterDays ? "danger" : "warning"}>{format.number(b.overdueDays)}</Badge> : "—"}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
      </Card>
      ) : null}
      {tab === "plans" ? (
      <Card id="plans">
        <CardHeader title={t("admin.plans.title")} description={t("admin.plans.hint")} />
        <div className="divide-y divide-border">
          {plans.map((pl) => (
            <CardBody key={pl.code}>
              <Form action={planSettingsAction}>
                <input type="hidden" name="code" value={pl.code} />
                <p className="flex flex-wrap items-center gap-2 font-semibold">
                  {localizedName(pl.name, locale)}
                  {pl.priceMonthlyMinor === 0n ? <Badge tone="warning">{t("admin.plans.noPrice")}</Badge> : <Badge>{money(pl.priceMonthlyMinor, pl.currency)}</Badge>}
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <TextField name="price" label={t("admin.plans.price")} defaultValue={minorToDecimalString(pl.priceMonthlyMinor, pl.currency)} inputMode="decimal" required />
                  <TextField name="maxUsers" label={t("admin.plans.maxUsers")} hint={t("admin.plans.unlimitedHint")} defaultValue={pl.maxUsers?.toString() ?? ""} inputMode="numeric" />
                  <TextField name="maxBranches" label={t("admin.plans.maxBranches")} hint={t("admin.plans.unlimitedHint")} defaultValue={pl.maxBranches?.toString() ?? ""} inputMode="numeric" />
                  <TextField name="trialDays" label={t("admin.plans.trialDays")} defaultValue={String(pl.trialDays)} inputMode="numeric" required />
                </div>
                {pl.billedClinics > 0 ? (
                  <label className="flex items-start gap-3 text-[0.875rem]">
                    <input type="checkbox" name="confirm" value="yes" className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
                    <span>{t("admin.plans.confirmPrice", { count: pl.billedClinics })}</span>
                  </label>
                ) : null}
                <SubmitButton variant="secondary">{t("common.save")}</SubmitButton>
              </Form>
            </CardBody>
          ))}
        </div>
      </Card>
      ) : null}
      {tab === "rules" ? (
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title={t("admin.billing.rules")} description={t("admin.billing.rulesHint")} />
          <CardBody>
            <Form action={billingSettingsAction}>
              <TextField name="dueDays" label={t("admin.billing.dueDays")} hint={t("admin.billing.dueDaysHint")} defaultValue={String(o.settings.dueDays)} inputMode="numeric" required />
              <TextField name="suspendAfterDays" label={t("admin.billing.suspendAfterDays")} hint={t("admin.billing.suspendAfterDaysHint")} defaultValue={String(o.settings.suspendAfterDays)} inputMode="numeric" required />
              <label className="flex items-start gap-3 text-[0.875rem]">
                <input type="checkbox" name="autoSuspend" defaultChecked={o.settings.autoSuspend} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
                <span>{t("admin.billing.autoSuspend")}</span>
              </label>
              <label className="flex items-start gap-3 text-[0.875rem]">
                <input type="checkbox" name="stopExpiredTrials" defaultChecked={o.settings.stopExpiredTrials} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
                <span>{t("admin.plans.stopExpiredTrials")}</span>
              </label>
              <SubmitButton>{t("common.save")}</SubmitButton>
            </Form>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title={t("admin.billing.runTitle")} description={t("admin.billing.runHint")} />
          <CardBody>
            <Form action={runBillingNowAction}>
              <SubmitButton variant="secondary">{t("admin.billing.runNow")}</SubmitButton>
            </Form>
          </CardBody>
        </Card>
      </div>
      ) : null}
    </div>
  );
}
