import { Activity, AlertTriangle, Building2, Clock, PauseCircle, Stethoscope, TrendingUp, UserPlus, Users, Wallet, ZapOff } from "lucide-react";
import Link from "next/link";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { Badge, ButtonLink, Card, CardHeader, EmptyState, PageHeader, STATUS_TONE, Stat, Table, Td, Th } from "@/components/ui/primitives";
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
    recentPlatformActivity(p, 8),
  ]);

  const count = (s: string) => o.rows.filter((r) => r.tenant.status === s).length;
  const overdue = o.rows.filter((r) => (r.balance?.overdueDays ?? 0) > 0).sort((a, b) => (b.balance?.overdueDays ?? 0) - (a.balance?.overdueDays ?? 0));
  const inactive = o.rows.filter((r) => r.tenant.status === "ACTIVE" && (r.daysSinceLogin === null || r.daysSinceLogin >= o.inactiveAfterDays));
  const attention = o.rows.filter((r) => r.trialOver || r.notBilled);
  const nearLimit = o.rows.filter((r) => r.nearLimit);
  const currency = o.rows.find((r) => r.tenant.subscription)?.tenant.subscription?.plan.currency ?? "UZS";

  // Platform totals, summed from the per-clinic figures already loaded (counts and sums only).
  const sum = (f: (r: (typeof o.rows)[number]) => number | bigint) => o.rows.reduce<bigint>((s, r) => s + BigInt(f(r)), 0n);
  const staff7d = Number(sum((r) => r.activity?.staff7d ?? 0));
  const visits30d = Number(sum((r) => r.activity?.appointments30d ?? 0));
  const patients30d = Number(sum((r) => r.activity?.newPatients30d ?? 0));
  const invoiced = sum((r) => r.balance?.invoicedMinor ?? 0n);
  const paid = sum((r) => r.balance?.paidMinor ?? 0n);
  const collectedPct = invoiced > 0n ? Number((paid * 100n) / invoiced) : 100;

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

      {/* Money: the monthly run rate is the hero, then what is collected and what is still owed. */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat
          variant="hero"
          className="col-span-2"
          label={t("admin.control.mrr")}
          value={money(o.mrr, currency)}
          icon={<TrendingUp />}
          hint={t("admin.dashboard.activeClinics", { count: count("ACTIVE") })}
        />
        <Stat variant="inset" label={t("admin.activity.collected")} value={money(paid, currency)} icon={<Wallet className="size-4" />} hint={t("admin.activity.collectionRate", { pct: collectedPct })} />
        <Stat variant="inset" label={t("admin.control.debt")} value={money(o.debt, currency)} icon={<AlertTriangle className="size-4" />} hint={t("admin.control.overdueCount", { count: overdue.length })} />
      </div>

      {/* Scale and health. */}
      <div className="mt-3 grid grid-cols-2 gap-3 sm:mt-4 sm:gap-4 lg:grid-cols-4">
        <Stat label={t("admin.activity.totalClinics")} value={format.number(o.rows.length)} icon={<Building2 className="size-4" />} hint={t("admin.control.trialCount", { count: count("TRIAL") })} />
        <Stat label={t("admin.activity.totalStaff")} value={format.number(staff7d)} icon={<Users className="size-4" />} />
        <Stat label={t("admin.activity.visits30d")} value={format.number(visits30d)} icon={<Stethoscope className="size-4" />} />
        <Stat label={t("admin.activity.patients30d")} value={format.number(patients30d)} icon={<UserPlus className="size-4" />} />
        <Stat label={t("admin.dashboard.tenantsSuspended")} value={format.number(count("SUSPENDED"))} icon={<PauseCircle className="size-4" />} />
        <Stat label={t("admin.control.inactive", { days: o.inactiveAfterDays })} value={format.number(inactive.length)} icon={<ZapOff className="size-4" />} />
        <Stat label={t("admin.control.nearLimit")} value={format.number(nearLimit.length)} icon={<AlertTriangle className="size-4" />} />
        <Stat label={t("admin.control.suspendRule")} value={t("admin.control.days", { count: o.settings.suspendAfterDays })} hint={o.settings.autoSuspend ? t("admin.control.autoOn") : t("admin.control.autoOff")} icon={<Clock className="size-4" />} />
      </div>

      {attention.length > 0 ? (
        <Card className="mt-6">
          <CardHeader title={t("admin.plans.attentionTitle")} description={t("admin.plans.attentionHint")} />
          <ul className="divide-y divide-border">
            {attention.map((r) => (
              <li key={r.tenant.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-[0.875rem] sm:px-6">
                <Link href={`/admin/clinics/${r.tenant.id}#subscription`} className="min-w-0 break-words font-medium hover:text-accent">
                  {r.tenant.name}
                </Link>
                <Badge tone="warning">{r.trialOver ? t("admin.plans.trialOver") : t("admin.plans.notBilled")}</Badge>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {overdue.length > 0 ? (
        <Card className="mt-6 overflow-hidden">
          <CardHeader title={t("admin.control.overdueTitle")} action={<ButtonLink href="/admin/billing" variant="ghost" size="sm">{t("nav.subscriptions")}</ButtonLink>} />
          <Table caption={t("admin.control.overdueTitle")}>
            <thead>
              <tr>
                <Th>{t("admin.clinics.colName")}</Th>
                <Th className="text-right">{t("admin.control.debt")}</Th>
                <Th className="text-right">{t("admin.control.overdueDays")}</Th>
                <Th>{t("admin.clinics.colStatus")}</Th>
              </tr>
            </thead>
            <tbody>
              {overdue.map((r) => (
                <tr key={r.tenant.id}>
                  <Td>
                    <Link href={`/admin/clinics/${r.tenant.id}#billing`} className="font-medium hover:text-accent">
                      {r.tenant.name}
                    </Link>
                  </Td>
                  <Td label={t("admin.control.debt")} className="text-right tabular-nums">{money(r.balance!.debtMinor, r.balance!.currency)}</Td>
                  <Td label={t("admin.control.overdueDays")} className="text-right tabular-nums">
                    <Badge tone={r.balance!.overdueDays > o.settings.suspendAfterDays ? "danger" : "warning"}>{format.number(r.balance!.overdueDays)}</Badge>
                  </Td>
                  <Td>
                    <Badge tone={STATUS_TONE[r.tenant.status]}>{t(`status.${r.tenant.status}`)}</Badge>
                  </Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Card>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <Card className="overflow-hidden lg:col-span-2">
          <CardHeader title={t("admin.control.allTitle")} description={t("admin.control.allHint")} action={<ButtonLink href="/admin/clinics" variant="ghost" size="sm">{t("nav.clinics")}</ButtonLink>} />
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
                  <Th className="text-right">{t("admin.control.staffCol")}</Th>
                  <Th className="text-right">{t("admin.control.visits30d")}</Th>
                  <Th className="text-right">{t("admin.control.patients30d")}</Th>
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
                      <Td label={t("admin.control.staffCol")} className="text-right tabular-nums">
                        {format.number(a?.staff7d ?? 0)} / {format.number(a?.activeStaff ?? 0)}
                        {plan?.maxUsers != null ? <span className="text-text-3"> ({format.number(plan.maxUsers)})</span> : null}
                      </Td>
                      <Td label={t("admin.control.visits30d")} className="text-right tabular-nums">{format.number(a?.appointments30d ?? 0)}</Td>
                      <Td label={t("admin.control.patients30d")} className="text-right tabular-nums">{format.number(a?.newPatients30d ?? 0)}</Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </Card>

        <Card>
          <CardHeader title={t("admin.activity.title")} description={t("admin.activity.hint")} action={<ButtonLink href="/admin/audit" variant="ghost" size="sm">{t("admin.activity.viewAll")}</ButtonLink>} />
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
