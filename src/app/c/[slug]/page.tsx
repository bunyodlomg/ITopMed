import { CalendarClock, CalendarDays, CheckCircle2, Circle, HandCoins, UserRound, Wallet } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { Alert, ButtonLink, Card, CardBody, CardHeader, Delta, EmptyState, PageHeader, Stat } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { doctorsWorkingOn, getDoctorDetail, getMyDoctorProfileId, listDoctors } from "@/server/clinic/doctors";
import { listServices } from "@/server/clinic/resources";
import { withAppContext } from "@/server/db";
import { redirect } from "next/navigation";
import { applyPendingSetup, practiceProfile } from "@/server/clinic/practice";
import { requestMeta } from "@/server/http";
import { formatHm, isoWeekday, todayIn } from "@/server/scheduling/time";
import { BarChart } from "@/components/bar-chart";
import { moneyFormatter } from "@/components/money";
import { incomeSummary } from "@/server/reception/desk";
import { FinanceOverview } from "@/components/finance-overview";
import { resolvePeriod } from "@/lib/finance-period";
import { controlCenter } from "@/server/clinic/oversight";
import { workplaces } from "@/server/clinic/structure";
import { currentWorkMode, modeHome } from "@/server/clinic/work-mode";
import { Fresh } from "@/components/fresh";

/** Coming back shows the screen at once; <Fresh /> then brings it up to date. */
export const unstable_dynamicStaleTime = 300;

/**
 * One dashboard, composed from role-specific sections:
 *  - Operations + setup (clinic owners/administrators)
 *  - Front desk: who works today (receptionists, managers — schedules.read)
 *  - My day (anyone with a practitioner profile)
 */
export default async function ClinicDashboard({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ setup?: string; fp?: string; from?: string; to?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  // A clinic created by the platform with a preset is finished for its field on the owner's first visit.
  if (await applyPendingSetup(ctx, await requestMeta())) redirect(`/c/${slug}?setup=ready`);
  // The doctor, the front desk and the cashier start on their own working screen.
  const mode = await currentWorkMode(ctx);
  if (mode === "doctor" || mode === "desk" || mode === "cashier") redirect(modeHome(ctx.tenant.slug, mode));
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const has = (p: Parameters<typeof ctx.permissions.has>[0]) => ctx.permissions.has(p);
  const tz = ctx.tenant.timezone;
  const today = todayIn(tz);
  const todayLabel = format.dateTime(new Date(`${today}T12:00:00Z`), { dateStyle: "full", timeZone: "UTC" });
  const isAdmin = has("clinic.settings.manage");
  const base = `/c/${ctx.tenant.slug}`;

  // Independent reads, each its own transaction: side by side, not one after another.
  const [[subscription, memberCount], working, myDetail, ops, control, allPlaces, practice] = await Promise.all([
    withAppContext({ tenantId: ctx.tenant.id, userId: ctx.principal.user.id }, async (tx) => [
      await tx.subscription.findUnique({ where: { tenantId: ctx.tenant.id } }),
      await tx.membership.count({ where: { tenantId: ctx.tenant.id, status: "ACTIVE" } }),
    ] as const),
    has("schedules.read") ? doctorsWorkingOn(ctx, today) : null,
    getMyDoctorProfileId(ctx).then((id) => (id ? getDoctorDetail(ctx, id) : null)),
    isAdmin
      ? Promise.all([listServices(ctx), listDoctors(ctx)]).then(([s, d]) => ({
          services: s.length,
          doctors: d.length,
          noSchedule: d.filter((x) => x.weeklyMinutes === 0).length,
        }))
      : null,
    // The administrator's day: today's visits, what waits for a decision, and which workplaces are really used.
    isAdmin && has("audit.read") ? controlCenter(ctx) : null,
    isAdmin ? workplaces(ctx) : null,
    ctx.roleKeys.includes("clinic_owner") && isAdmin ? practiceProfile(ctx) : null,
  ]);
  const myToday = myDetail && !myDetail.exceptions.some((e) => e.localDate === today) ? myDetail.schedules.filter((s) => s.weekday === isoWeekday(today)) : [];

  const steps = ops
    ? [
        { done: memberCount > 1, label: t("clinic.dashboard.setupStaff"), href: `${base}/staff` },
        { done: ops.services > 0 && ops.doctors > 0, label: t("clinic.dashboard.setupStructure"), href: `${base}/structure` },
        { done: ops.services > 0, label: t("clinic.dashboard.setupServices"), href: `${base}/services` },
        { done: ops.doctors > 0 && ops.noSchedule === 0, label: t("clinic.dashboard.setupDoctors"), href: `${base}/doctors` },
      ]
    : [];

  const todo = steps.filter((s) => !s.done);
  const places = allPlaces?.filter((p) => p.on) ?? null;
  const booked = control?.appointments ?? {};
  const today4 = [
    { label: t("control.visitsToday"), value: Object.entries(booked).reduce((n, [k, v]) => n + (k === "CANCELLED" ? 0 : v), 0) },
    { label: t("clinic.dashboard.waiting"), value: (booked.CHECKED_IN ?? 0) + (booked.IN_PROGRESS ?? 0) },
    { label: t("clinic.dashboard.finished"), value: booked.COMPLETED ?? 0 },
    { label: t("clinic.dashboard.doctorsNow"), value: working?.length ?? 0 },
  ];
  const alerts = control
    ? [
        { label: t("control.unbilledVisits"), count: control.clinical.unbilledVisits, href: `${base}/control` },
        { label: t("control.openEncounters"), count: control.clinical.openEncounters, href: `${base}/control` },
        { label: t("control.draftNotes"), count: control.clinical.draftNotes.reduce((n, d) => n + d.count, 0), href: `${base}/control` },
        { label: t("control.shiftDifferences"), count: control.shiftDifferences.length, href: `${base}/control` },
        { label: t("control.breakGlass"), count: control.security.breakGlass, href: `${base}/audit` },
        { label: t("clinic.dashboard.opsNoSchedule"), count: ops?.noSchedule ?? 0, href: `${base}/doctors` },
      ].filter((a) => a.count > 0)
    : [];

  const sp = await searchParams;
  // Clinic owners and accountants get the full money overview; others with billing access the simple 14-day card.
  const finance = has("finance.reports") ? resolvePeriod(today, sp.fp, sp.from, sp.to) : null;
  const [income, money] = await Promise.all([finance ? Promise.resolve(null) : incomeSummary(ctx), moneyFormatter()]);
  // Changes against the previous period, from the same 14-day series (no extra query).
  const change = (now: number, before: number) => {
    if (before <= 0) return null;
    const pct = Math.round(((now - before) / before) * 100);
    return { value: `${Math.abs(pct)}%`, direction: pct > 0 ? ("up" as const) : pct < 0 ? ("down" as const) : ("flat" as const) };
  };
  const series = income ? income.days.map((d) => Number(d.amountMinor)) : [];
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const todayDelta = series.length >= 2 ? change(series.at(-1)!, series.at(-2)!) : null;
  const weekDelta = series.length >= 14 ? change(sum(series.slice(-7)), sum(series.slice(-14, -7))) : null;

  const isOwner = ctx.roleKeys.includes("clinic_owner") && ctx.permissions.has("clinic.settings.manage");
  const setupParam = sp.setup;
  const setupDone = setupParam === "done" || setupParam === "ready";
  const showSetup = isOwner && !setupDone && !practice?.setupCompletedAt;

  return (
    <>
      <Fresh />
      <PageHeader
        eyebrow={`${ctx.tenant.name} · ${todayLabel}`}
        title={t("clinic.dashboard.welcome", { name: ctx.principal.user.fullName })}
      />
      {setupDone ? <Alert tone="success">{t(setupParam === "ready" ? "setup.ready" : "setup.done")}</Alert> : null}
      {showSetup ? (
        <Card>
          <CardBody className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0 max-w-xl">
              <p className="text-[0.9375rem] font-semibold">{t("setup.promptTitle")}</p>
              <p className="mt-1 text-[0.875rem] text-text-2">{t("setup.promptBody")}</p>
            </div>
            <ButtonLink href={`/c/${ctx.tenant.slug}/setup`}>{t("setup.open")}</ButtonLink>
          </CardBody>
        </Card>
      ) : null}
      {subscription?.status === "TRIALING" && subscription.trialEndsAt ? (
        <div className="mb-6">
          {subscription.trialEndsAt < new Date() ? (
            <Alert tone="warning">{t("clinic.dashboard.trialOver")}</Alert>
          ) : (
            <Alert tone="accent">{t("clinic.dashboard.trial", { date: format.dateTime(subscription.trialEndsAt, { dateStyle: "long" }) })}</Alert>
          )}
        </div>
      ) : null}

      <div className="space-y-6">
        {control ? (
          <div className="grid gap-4 lg:grid-cols-12">
            <Card className="lg:col-span-7">
              <CardHeader title={t("control.today")} />
              <dl className="grid grid-cols-2 gap-x-4 gap-y-5 px-5 pb-6 pt-4 sm:grid-cols-4 sm:px-6">
                {today4.map((x) => (
                  <div key={x.label} className="flex min-w-0 flex-col-reverse justify-end gap-1">
                    <dt className="text-[0.8125rem] text-text-2">{x.label}</dt>
                    <dd className="text-[1.75rem] font-semibold leading-none tracking-[-0.02em] tabular-nums">{format.number(x.value)}</dd>
                  </div>
                ))}
              </dl>
            </Card>
            <Card className="lg:col-span-5">
              <CardHeader title={t("clinic.dashboard.attentionTitle")} />
              {alerts.length ? (
                <ul className="pb-3 pt-2">
                  {alerts.map((a) => (
                    <li key={a.label}>
                      <Link href={a.href} className="flex min-h-11 items-center justify-between gap-3 px-5 py-2 text-[0.875rem] hover:bg-surface-2 sm:px-6">
                        <span className="min-w-0">{a.label}</span>
                        <span className="grid h-6 min-w-6 shrink-0 place-items-center rounded-[6px] bg-warning-soft px-1.5 text-[0.8125rem] font-semibold tabular-nums text-warning">{format.number(a.count)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="flex items-center gap-2 px-5 pb-6 pt-4 text-[0.875rem] text-text-2 sm:px-6">
                  <CheckCircle2 aria-hidden className="size-5 shrink-0 text-success" />
                  {t("control.allGood")}
                </p>
              )}
            </Card>
          </div>
        ) : null}
        {todo.length ? (
          <Card>
            <CardHeader title={t("clinic.dashboard.setup")} />
            <ul className="pb-3 pt-2">
              {todo.map((s) => (
                <li key={s.label}>
                  <Link href={s.href} className="flex min-h-11 items-center gap-3 px-5 py-2 text-[0.875rem] font-medium hover:bg-surface-2 hover:text-accent sm:px-6">
                    <Circle aria-hidden className="size-5 shrink-0 text-text-3" />
                    {s.label}
                  </Link>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        {finance ? <FinanceOverview ctx={ctx} period={finance} base={base} /> : null}
        {income ? (
          <div className="grid gap-4 lg:grid-cols-12 lg:gap-6">
            {/* The figures: today is the hero (the one blue panel), the rest are quiet tiles. */}
            <Card className="p-3 sm:p-4 lg:col-span-5">
              <div className="grid h-full grid-cols-2 gap-3">
                <Stat
                  variant="hero"
                  label={t("clinic.dashboard.incomeToday")}
                  value={money(income.todayMinor, income.currency)}
                  icon={<Wallet />}
                  delta={todayDelta ? <span className="rounded-[8px] bg-white/20 px-1.5 py-0.5 font-semibold">{todayDelta.direction === "down" ? "\u2193" : "\u2191"} {todayDelta.value}</span> : undefined}
                  hint={todayDelta ? t("clinic.dashboard.vsYesterday") : undefined}
                />
                <Stat
                  variant="inset"
                  label={t("clinic.dashboard.incomeWeek")}
                  value={money(income.weekMinor, income.currency)}
                  icon={<CalendarDays />}
                  delta={weekDelta ? <Delta {...weekDelta} /> : undefined}
                  hint={weekDelta ? t("clinic.dashboard.vsPrevWeek") : undefined}
                />
                <Stat variant="inset" className={working ? undefined : "col-span-2"} label={t("clinic.dashboard.debtTotal")} value={money(income.debtMinor, income.currency)} icon={<HandCoins />} />
                {working ? <Stat variant="inset" label={t("clinic.dashboard.doctorsToday")} value={format.number(working.length)} hint={t("clinic.dashboard.doctorsTodayHint")} icon={<UserRound />} /> : null}
              </div>
            </Card>
            <Card className="lg:col-span-7">
              <CardHeader title={t("clinic.dashboard.incomeTitle")} description={t("clinic.dashboard.chartLabel")} />
              <CardBody>
                <BarChart
                    label={t("clinic.dashboard.chartLabel")}
                    bars={income.days.map((d) => ({ key: d.date, short: d.date.slice(8), value: Number(d.amountMinor), display: money(d.amountMinor, income.currency) as unknown as string, highlight: d.date === today }))}
                />
              </CardBody>
            </Card>
          </div>
        ) : null}
        {places ? (
          <Card>
            <CardHeader title={t("structure.placesTitle")} description={t("structure.placesHint")} action={<ButtonLink href={`${base}/structure`} variant="secondary" size="sm">{t("nav.structure")}</ButtonLink>} />
            <ul className="grid gap-x-8 px-5 pb-4 pt-2 sm:grid-cols-2 sm:px-6">
              {places.map((p) => (
                <li key={p.section} className="flex items-start gap-3 border-b border-border py-3 text-[0.875rem]">
                  <span aria-hidden className={p.count30d > 0 ? "mt-1.5 size-2.5 shrink-0 rounded-full bg-success" : "mt-1.5 size-2.5 shrink-0 rounded-full border border-border-strong"} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{t(`structure.section.${p.section}`)}</span>
                    <span className="block text-[0.8125rem] text-text-2">{p.people.length ? p.people.join(", ") : t("structure.nobody")}</span>
                  </span>
                  <span className="shrink-0 text-right text-[0.8125rem] text-text-2">{p.lastAt ? format.relativeTime(p.lastAt) : t("structure.idle")}</span>
                </li>
              ))}
            </ul>
          </Card>
        ) : null}
        {myDetail && !isAdmin ? (
          <Card>
            <CardHeader title={t("clinic.dashboard.myDay")} action={<ButtonLink href={`${base}/my-schedule`} variant="ghost" size="sm">{t("clinic.dashboard.openMySchedule")}</ButtonLink>} />
            <CardBody>
              <p className="text-[0.8125rem] font-medium text-text-2">{t("clinic.dashboard.myHoursToday")}</p>
              {myToday.length === 0 ? (
                <p className="mt-1 text-[0.9375rem]">{t("clinic.dashboard.notWorkingToday")}</p>
              ) : (
                <ul className="mt-2 flex flex-wrap gap-2">
                  {myToday.map((b) => (
                    <li key={b.id} className="rounded-xl bg-accent-soft px-3 py-2 text-[0.875rem] text-accent">
                      <span className="font-semibold tabular-nums">{formatHm(b.startMinute)}–{formatHm(b.endMinute)}</span> · {b.branch.name}
                      {b.room ? ` · ${b.room.name}` : ""}
                    </li>
                  ))}
                </ul>
              )}
              {!working ? <p className="mt-4 text-[0.8125rem] text-text-3">{t("clinic.dashboard.appointmentsNext")}</p> : null}
            </CardBody>
          </Card>
        ) : null}

        {working && !isAdmin ? (
          <Card>
            <CardHeader title={t("clinic.dashboard.frontDesk")} description={t("clinic.dashboard.working", { date: todayLabel })} />
            {working.length === 0 ? (
              <EmptyState icon={<CalendarClock className="size-6" />} title={t("clinic.dashboard.nobodyWorking")} description={t("clinic.dashboard.appointmentsNext")} />
            ) : (
              <>
                <ul className="divide-y divide-border">
                  {working.map((d) => (
                    <li key={d.profileId} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3">
                      <div className="min-w-0">
                        <p className="font-medium">{d.fullName}</p>
                        <p className="text-[0.8125rem] text-text-2">{t(`specialties.${d.specialty}` as never)}</p>
                      </div>
                      <ul className="flex flex-wrap gap-1.5">
                        {d.blocks.map((b, i) => (
                          <li key={i} className="rounded-lg bg-sunken px-2.5 py-1 text-[0.8125rem] tabular-nums">
                            {formatHm(b.startMinute)}–{formatHm(b.endMinute)} · {b.branchName}
                            {b.roomName ? ` · ${b.roomName}` : ""}
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
                <p className="border-t border-border px-6 py-3 text-[0.8125rem] text-text-3">{t("clinic.dashboard.appointmentsNext")}</p>
              </>
            )}
          </Card>
        ) : null}

      </div>
    </>
  );
}
