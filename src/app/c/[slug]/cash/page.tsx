import { Banknote, CreditCard, Smartphone, Undo2, Wallet } from "lucide-react";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { CountedCash } from "@/components/counted-cash";
import { BarChart } from "@/components/bar-chart";
import { StackedBars } from "@/components/finance-overview";
import { moneyFormatter } from "@/components/money";
import { Form, SelectField, SubmitButton, TextField } from "@/components/ui/form";
import { FinanceNav } from "@/components/finance-nav";
import { Badge, Card, CardBody, CardHeader, DescriptionList, PageHeader, Stat } from "@/components/ui/primitives";
import { methodGroup } from "@/lib/finance-period";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { patientName } from "@/components/patients";
import { requireClinic } from "@/server/auth/guards";
import { myShifts, shiftTakings } from "@/server/billing/cash";
import { listOperationalBranches } from "@/server/clinic/context";
import { closeShiftAction, openShiftAction } from "../../../billing-actions";

export default async function CashPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "cash.shift");
  const [t, format, money, shifts, branches] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter(), myShifts(ctx), listOperationalBranches(ctx)]);
  const tz = ctx.tenant.timezone;
  const open = shifts.filter((s) => s.status === "OPEN");
  const closed = shifts.filter((s) => s.status === "CLOSED");
  const openBranches = new Set(open.map((s) => s.branchId));
  const free = branches.filter((b) => !openBranches.has(b.id));
  const tf = await getTranslations("finance");
  const locale = await getLocale();
  // One query per open shift (usually one): the takings for the live charts.
  const takings = new Map<string, Awaited<ReturnType<typeof shiftTakings>>>();
  for (const s of open) takings.set(s.id, await shiftTakings(ctx, s));

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <FinanceNav ctx={ctx} active="cash" />
      <PageHeader title={t("clinic.cash.title")} description={t("clinic.cash.subtitle")} />

      {open.map((s) => {
        const tk = takings.get(s.id)!;
        const g = { cash: 0n, card: 0n, other: 0n };
        // What was taken, by method; what was handed back stands apart.
        let returned = 0n;
        for (const r of tk.rows) {
          if (r.refund) returned -= r.amount;
          else g[methodGroup(r.method)] += r.amount;
        }
        const total = g.cash + g.card + g.other;
        const span = Math.max(0, tk.lastHour - tk.firstHour);
        const hours = Array.from({ length: Math.min(24, span + 1) }, (_, i) => tk.firstHour + i);
        const m = (v: bigint) => money(v, s.currency) as unknown as string;
        const items = hours.map((h) => {
          const b = { cash: 0n, card: 0n, other: 0n };
          for (const r of tk.rows) if (r.hour === h) b[methodGroup(r.method)] += r.amount;
          return { key: String(h), label: `${String(h).padStart(2, "0")}:00`, ...b, money: m };
        });
        return (
          <section key={`tk-${s.id}`} aria-label={t("clinic.cash.takingsTitle")} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              <Stat variant="hero" label={t("clinic.cash.takingsTotal")} value={money(total, s.currency)} icon={<Wallet />} hint={tf("payments", { count: tk.payments })} />
              <Stat label={tf("cash")} value={money(g.cash, s.currency)} icon={<Banknote />} />
              <Stat label={tf("card")} value={money(g.card, s.currency)} icon={<CreditCard />} />
              <Stat label={tf("other")} value={money(g.other, s.currency)} icon={<Smartphone />} />
              <Stat label={t("clinic.billing.refunded")} value={money(returned, s.currency)} icon={<Undo2 />} hint={t("credit.refunds", { count: tk.refunds })} />
              <Stat label={t("dayReport.net")} value={money(total - returned, s.currency)} icon={<Wallet />} />
            </div>
            <Card>
              <CardHeader title={t("clinic.cash.takingsTitle")} description={t("clinic.cash.takingsHint")} />
              <CardBody>
                {tk.rows.length === 0 ? (
                  <p className="text-[0.875rem] text-text-2">{t("clinic.cash.noTakings")}</p>
                ) : (
                  <StackedBars caption={t("clinic.cash.takingsTitle")} names={{ cash: tf("cash"), card: tf("card"), other: tf("other"), total: tf("totalShort"), table: tf("table") }} items={items} />
                )}
              </CardBody>
            </Card>
            {tk.recent.length ? (
              <Card>
                <CardHeader title={t("clinic.cash.recentTitle")} description={t("clinic.cash.recentHint", { count: tk.payments })} />
                <ul className="divide-y divide-border">
                  {tk.recent.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-6 py-3 text-[0.875rem]">
                      <span className="w-12 shrink-0 tabular-nums text-text-3">{format.dateTime(r.at, { timeStyle: "short", timeZone: tz })}</span>
                      <span className="min-w-0 flex-1">
                        {ctx.permissions.has("billing.read") ? (
                          <Link href={`/c/${ctx.tenant.slug}/billing/${r.invoiceId}`} className="font-medium hover:text-accent">{patientName(r.patient)}</Link>
                        ) : (
                          <span className="font-medium">{patientName(r.patient)}</span>
                        )}
                      </span>
                      <Badge tone={methodGroup(r.method) === "cash" ? "success" : methodGroup(r.method) === "card" ? "accent" : "neutral"}>{t(`paymentMethod.${r.method}` as never)}</Badge>
                      <span className="min-w-[7rem] text-right font-semibold tabular-nums">
                        {money(r.amount, s.currency)}
                        {r.refunded > 0n ? <span className="block text-[0.75rem] font-normal text-danger">−{money(r.refunded, s.currency)}</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
          </section>
        );
      })}

      {open.map((s) => (
        <Card key={s.id}>
          <CardHeader title={`${t("clinic.cash.current")} · ${s.branch.name}`} action={<Badge tone="success">{t("status.OPEN")}</Badge>} />
          <CardBody className="space-y-5">
            <DescriptionList
              items={[
                { label: t("clinic.cash.openedAt"), value: format.dateTime(s.openedAt, { dateStyle: "medium", timeStyle: "short", timeZone: tz }) },
                { label: t("clinic.cash.openingFloat"), value: money(s.openingFloatMinor, s.currency) },
                { label: t("clinic.cash.cashIn"), value: money(s.live!.cashIn, s.currency) },
                { label: t("clinic.cash.cashOut"), value: money(s.live!.cashOut, s.currency) },
                { label: t("clinic.cash.expected"), value: <span className="text-[1.125rem] font-semibold">{money(s.live!.expected, s.currency)}</span> },
              ]}
            />
            <Form action={closeShiftAction} className="border-t border-border pt-4">
              <input type="hidden" name="$slug" value={ctx.tenant.slug} />
              <input type="hidden" name="shiftId" value={s.id} />
              <CountedCash
                expectedMinor={s.live!.expected.toString()}
                currency={s.currency}
                locale={locale}
                labels={{ field: t("clinic.cash.counted"), hint: t("clinic.cash.countHint"), matches: t("clinic.cash.balanced"), shortage: t("clinic.cash.shortage"), surplus: t("clinic.cash.surplus") }}
              />
              <SubmitButton variant="secondary">{t("clinic.cash.close")}</SubmitButton>
            </Form>
          </CardBody>
        </Card>
      ))}

      {open.length === 0 ? <p className="text-[0.875rem] text-text-2">{t("clinic.cash.noShift")}</p> : null}

      {free.length > 0 ? (
        <Card>
          <CardHeader title={t("clinic.cash.open")} />
          <CardBody>
            <Form action={openShiftAction}>
              <input type="hidden" name="$slug" value={ctx.tenant.slug} />
              <div className="grid gap-3 sm:grid-cols-3">
                <SelectField name="branchId" label={t("clinic.cash.branch")} options={free.map((b) => ({ value: b.id, label: b.name }))} />
                <TextField name="openingFloat" label={t("clinic.cash.openingFloat")} inputMode="numeric" defaultValue="0" />
                <SelectField name="currency" label={t("clinic.cash.currency")} defaultValue={ctx.tenant.currency} options={[{ value: "UZS", label: "UZS" }, { value: "USD", label: "USD" }]} />
              </div>
              <SubmitButton>{t("clinic.cash.open")}</SubmitButton>
            </Form>
          </CardBody>
        </Card>
      ) : null}

      {closed.length > 0 ? (
        <Card>
          <CardHeader title={t("clinic.cash.history")} />
          {closed.length > 1 ? (
            <CardBody className="border-b border-border">
              <BarChart
                label={t("clinic.cash.historyChart")}
                bars={[...closed].reverse().map((s) => ({
                  key: s.id,
                  short: format.dateTime(s.openedAt, { day: "numeric", month: "short", timeZone: tz }),
                  value: Number(s.countedCashMinor ?? 0n),
                  display: money(s.countedCashMinor ?? 0n, s.currency) as unknown as string,
                }))}
              />
            </CardBody>
          ) : null}
          <ul className="divide-y divide-border">
            {closed.map((s) => {
              const diff = s.differenceMinor ?? 0n;
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-6 py-3 text-[0.875rem]">
                  <div>
                    <p className="font-medium">{s.branch.name}</p>
                    <p className="text-[0.78125rem] text-text-3">
                      {format.dateTime(s.openedAt, { dateStyle: "medium", timeStyle: "short", timeZone: tz })} → {s.closedAt ? format.dateTime(s.closedAt, { timeStyle: "short", timeZone: tz }) : ""}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="tabular-nums">
                      {t("clinic.cash.expected")}: {money(s.expectedCashMinor ?? 0n, s.currency)} · {t("clinic.cash.counted")}: {money(s.countedCashMinor ?? 0n, s.currency)}
                    </p>
                    <Badge tone={diff === 0n ? "success" : diff < 0n ? "danger" : "warning"}>
                      {diff === 0n ? t("clinic.cash.balanced") : `${diff < 0n ? t("clinic.cash.shortage") : t("clinic.cash.surplus")} ${money(diff < 0n ? -diff : diff, s.currency)}`}
                    </Badge>
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
