import { Activity, Building2, CheckCircle2 } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { Badge, ButtonLink, Card, CardHeader, EmptyState, PageHeader, STATUS_TONE, Table, Td, Th } from "@/components/ui/primitives";
import { localizedName } from "@/lib/localized";
import { requirePlatform } from "@/server/auth/guards";
import { billingOverview, recentPlatformActivity } from "@/server/platform/billing";

/**
 * The SuperAdmin's control room: the platform's money, scale and health on one
 * screen, then what needs a decision, and a live record of what has been done.
 * Every figure is a count or a sum computed in the database; no clinical
 * content ever reaches the console.
 */
export default async function AdminDashboard() {
  const p = await requirePlatform("tenants.read");
  const [t, format, locale, money, o, activity] = await Promise.all([
    getTranslations(),
    getFormatter(),
    getLocale(),
    moneyFormatter(),
    billingOverview(p),
    recentPlatformActivity(p, 6),
  ]);

  const count = (s: string) => o.rows.filter((r) => r.tenant.status === s).length;
  const overdue = o.rows.filter((r) => (r.balance?.overdueDays ?? 0) > 0).sort((a, b) => (b.balance?.overdueDays ?? 0) - (a.balance?.overdueDays ?? 0));
  const inactive = o.rows.filter((r) => r.tenant.status === "ACTIVE" && (r.daysSinceLogin === null || r.daysSinceLogin >= o.inactiveAfterDays));
  // One list of what needs a decision, the most urgent first; each clinic once per reason.
  const alerts = [
    ...overdue.map((r) => ({ key: `d${r.tenant.id}`, name: r.tenant.name, href: `/admin/clinics/${r.tenant.id}?tab=money`, tone: "danger" as const, text: `${money(r.balance!.debtMinor, r.balance!.currency)} · ${t("admin.billing.overdueBy", { days: r.balance!.overdueDays })}` })),
    ...o.rows.filter((r) => r.trialOver || r.notBilled).map((r) => ({ key: `t${r.tenant.id}`, name: r.tenant.name, href: `/admin/clinics/${r.tenant.id}?tab=money`, tone: "warning" as const, text: r.trialOver ? t("admin.plans.trialOver") : t("admin.plans.notBilled") })),
    ...o.rows.filter((r) => r.nearLimit).map((r) => ({ key: `l${r.tenant.id}`, name: r.tenant.name, href: `/admin/clinics/${r.tenant.id}?tab=money`, tone: "warning" as const, text: t("admin.control.nearLimit") })),
    ...inactive.map((r) => ({ key: `i${r.tenant.id}`, name: r.tenant.name, href: `/admin/clinics/${r.tenant.id}`, tone: "neutral" as const, text: t("admin.control.inactive", { days: o.inactiveAfterDays }) })),
  ];
  const currency = o.rows.find((r) => r.tenant.subscription)?.tenant.subscription?.plan.currency ?? "UZS";

  // Platform totals, summed from the per-clinic figures already loaded (counts and sums only).
  const sum = (f: (r: (typeof o.rows)[number]) => number | bigint) => o.rows.reduce<bigint>((s, r) => s + BigInt(f(r)), 0n);
  const paid = sum((r) => r.balance?.paidMinor ?? 0n);

  return (
    <>
      <PageHeader
        title={t("admin.dashboard.title")}
        description={t("admin.dashboard.subtitle")}
        action={
          <ButtonLink href="/admin/clinics/new">
            <Building2 aria-hidden className="size-4" />
            {t("admin.dashboard.newClinic")}
          </ButtonLink>
        }
      />

      <div className="grid gap-4 lg:grid-cols-12">
        {/* The month's money leads; what is collected and owed stands under it. */}
        <div className="@container bg-hero flex min-w-0 flex-col justify-between gap-6 rounded-[var(--radius-card)] p-5 text-on-hero shadow-hero sm:p-6 lg:col-span-7">
          <div>
            <p className="text-[0.90625rem] font-medium">{t("admin.control.mrr")}</p>
            <p className="mt-2 text-[clamp(1.75rem,9cqi,2.75rem)] font-semibold leading-[1.1] tracking-[-0.03em] tabular-nums [overflow-wrap:anywhere]">{money(o.mrr, currency)}</p>
            <p className="mt-2 text-[0.84375rem]">{t("admin.dashboard.activeClinics", { count: count("ACTIVE") })}</p>
          </div>
          <dl className="grid gap-x-6 gap-y-3 border-t border-white/20 pt-4 sm:grid-cols-2">
            <div>
              <dt className="text-[0.8125rem]">{t("admin.activity.collected")}</dt>
              <dd className="mt-0.5 text-[1.125rem] font-semibold tabular-nums">{money(paid, currency)}</dd>
            </div>
            <div>
              <dt className="text-[0.8125rem]">{t("admin.control.debt")}</dt>
              <dd className="mt-0.5 text-[1.125rem] font-semibold tabular-nums">{money(o.debt, currency)}</dd>
            </div>
          </dl>
        </div>

        <Card className="lg:col-span-5">
          <CardHeader title={t("admin.control.attentionTitle")} />
          {alerts.length === 0 ? (
            <p className="flex items-center gap-2 px-5 pb-6 pt-4 text-[0.875rem] text-text-2 sm:px-6">
              <CheckCircle2 aria-hidden className="size-5 shrink-0 text-success" />
              {t("admin.control.allGood")}
            </p>
          ) : (
            <ul className="scroll-quiet max-h-64 overflow-y-auto pb-3 pt-2" tabIndex={0} aria-label={t("admin.control.attentionTitle")}>
              {alerts.map((a) => (
                <li key={a.key}>
                  <Link href={a.href} className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-5 py-2 text-[0.875rem] hover:bg-surface-2 sm:px-6">
                    <span className="min-w-0 break-words font-medium">{a.name}</span>
                    <Badge tone={a.tone}>{a.text}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <div className="mt-6 grid gap-6 items-start lg:grid-cols-3">
        <Card className="overflow-hidden lg:col-span-2">
          <CardHeader title={t("admin.control.allTitle")} action={<ButtonLink href="/admin/clinics" variant="ghost" size="sm">{t("nav.clinics")}</ButtonLink>} />
          {o.rows.length === 0 ? (
            <EmptyState icon={<Building2 className="size-6" />} title={t("admin.clinics.empty")} description={t("admin.clinics.emptyHint")} />
          ) : (
            <Table caption={t("admin.control.allTitle")}>
              <thead>
                <tr>
                  <Th>{t("admin.clinics.colName")}</Th>
                  <Th>{t("admin.clinics.colPlan")}</Th>
                  <Th className="text-right">{t("admin.control.debt")}</Th>
                  <Th>{t("admin.control.lastActivity")}</Th>
                  <Th className="text-right">{t("admin.control.visits30d")}</Th>
                </tr>
              </thead>
              <tbody>
                {o.rows.map((r) => {
                  const plan = r.tenant.subscription?.plan;
                  const a = r.activity;
                  return (
                    <tr key={r.tenant.id} className="transition-colors hover:bg-surface-2">
                      <Td>
                        <Link href={`/admin/clinics/${r.tenant.id}`} className="font-medium hover:text-accent">
                          {r.tenant.name}
                        </Link>
                        <span className="mt-1 flex flex-wrap gap-1">
                          <Badge tone={STATUS_TONE[r.tenant.status]}>{t(`status.${r.tenant.status}`)}</Badge>
                          {r.nearLimit ? <Badge tone="warning">{t("admin.control.limitBadge")}</Badge> : null}
                        </span>
                      </Td>
                      <Td label={t("admin.clinics.colPlan")} className="text-text-2">
                        {plan ? localizedName(plan.name, locale) : "—"}
                        {r.tenant.subscription?.status === "TRIALING" && r.tenant.subscription.trialEndsAt ? (
                          <span className="block text-[0.75rem] text-text-3">{t("admin.control.trialUntil", { date: format.dateTime(r.tenant.subscription.trialEndsAt, { dateStyle: "medium" }) })}</span>
                        ) : null}
                      </Td>
                      <Td label={t("admin.control.debt")} className="text-right tabular-nums">
                        {r.balance && r.balance.debtMinor > 0n ? (
                          <span className={r.balance.overdueDays > 0 ? "font-medium text-danger" : undefined}>{money(r.balance.debtMinor, r.balance.currency)}</span>
                        ) : (
                          <span className="text-text-3">—</span>
                        )}
                      </Td>
                      <Td label={t("admin.control.lastActivity")} className="text-text-2">
                        {a?.lastLoginAt ? format.relativeTime(new Date(a.lastLoginAt)) : t("common.never")}
                      </Td>
                      <Td label={t("admin.control.visits30d")} className="text-right tabular-nums">{format.number(a?.appointments30d ?? 0)}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>

        <Card>
          <CardHeader title={t("admin.activity.title")} action={<ButtonLink href="/admin/audit" variant="ghost" size="sm">{t("admin.activity.viewAll")}</ButtonLink>} />
          {activity.length === 0 ? (
            <EmptyState icon={<Activity className="size-6" />} title={t("admin.activity.none")} />
          ) : (
            <ul className="divide-y divide-border">
              {activity.map((e) => {
                const key = `admin.activity.events.${e.action.replaceAll(".", "_")}`;
                return (
                  <li key={e.id} className="px-5 py-3 sm:px-6">
                    <p className="flex items-start gap-2 text-[0.875rem] font-medium">
                      <Activity aria-hidden className="mt-0.5 size-3.5 shrink-0 text-text-3" />
                      <span className="min-w-0 break-words">{t.has(key as never) ? t(key as never) : <span className="font-mono text-[0.8125rem]">{e.action}</span>}</span>
                    </p>
                    <p className="mt-1 pl-[1.375rem] text-[0.75rem] text-text-3">
                      <span>{e.actorName ?? t("admin.activity.system")}</span>
                      {e.clinicName ? <span> · {e.clinicName}</span> : null}
                      <span> · {format.relativeTime(e.createdAt)}</span>
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
