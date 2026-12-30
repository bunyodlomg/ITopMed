import { IntentLink as Link } from "@/components/ui/intent-link";
import { explain } from "@/server/auth/explain";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { Alert, Card, CardHeader, PageHeader, Stat, Table, Td, Th, buttonClass } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { myAdjustments, myPayouts } from "@/server/billing/payouts";
import { myEarnings } from "@/server/billing/earnings";
import { addDays, isoWeekday, todayIn } from "@/server/scheduling/time";
import { Fresh } from "@/components/fresh";

/** Coming back shows the screen at once; <Fresh /> then brings it up to date. */
export const unstable_dynamicStaleTime = 300;

const PERIODS = ["today", "week", "month"] as const;

/** A doctor's own money: received for their patients, by day, and their share at the clinic's percent. */
export default async function MyEarningsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ period?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  const sp = await searchParams;
  const period = (PERIODS as readonly string[]).includes(sp.period ?? "") ? (sp.period as (typeof PERIODS)[number]) : "week";
  const today = todayIn(ctx.tenant.timezone);
  const from = period === "today" ? today : period === "week" ? addDays(today, 1 - isoWeekday(today)) : `${today.slice(0, 8)}01`;
  const data = await myEarnings(ctx, from, today).catch((e) => {
    explain(slug, e);
    throw e;
  });
  const [t, format, money, paid, adjustments] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter(), myPayouts(ctx), myAdjustments(ctx)]);
  const monthName = (m: string) => format.dateTime(new Date(`${m}-01T00:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" });
  const te = (k: string, v?: Record<string, string | number>) => t(`clinic.earnings.${k}` as never, v as never);
  const dayLabel = (d: string) => format.dateTime(new Date(`${d}T12:00:00Z`), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

  return (
    <div className="space-y-6">
      <Fresh />
      <PageHeader title={te("title")} description={te("subtitle")} />
      <div className="flex flex-wrap gap-2">
        {PERIODS.map((p) => (
          <Link key={p} href={`?period=${p}`} className={buttonClass(p === period ? "primary" : "secondary", "sm")} aria-current={p === period ? "page" : undefined}>
            {te(`period.${p}`)}
          </Link>
        ))}
      </div>
      {data.percent === null ? <Alert tone="neutral">{te("noPercent")}</Alert> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        {(data.totals.length ? data.totals : [{ currency: ctx.tenant.currency, net: 0n, share: data.percent === null ? null : 0n }]).map((x) => (
          <Card key={x.currency} className="p-5">
            <Stat label={te("received")} value={money(x.net, x.currency)} />
            {x.share !== null ? <Stat label={te("share", { percent: data.percent ?? 0 })} value={money(x.share, x.currency)} /> : null}
          </Card>
        ))}
      </div>
      {paid.length ? (
        <Card>
          <CardHeader title={te("paidTitle")} />
          <ul className="divide-y divide-border">
            {paid.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-2.5 text-[0.875rem] sm:px-6">
                <span className="min-w-0">
                  {p.month ? <span className="font-medium">{monthName(p.month)}</span> : null}
                  <span className="block text-[0.78125rem] text-text-3">{format.dateTime(p.spentOn, { dateStyle: "medium", timeZone: "UTC" })}</span>
                </span>
                <span className="font-semibold tabular-nums">{money(p.amountMinor, p.currency)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card className="overflow-hidden">
        <CardHeader title={te("byDay")} />
        {data.days.length === 0 ? (
          <p className="px-5 pb-5 text-[0.875rem] text-text-2 sm:px-6">{te("none")}</p>
        ) : (
          <Table caption={te("byDay")}>
            <thead>
              <tr>
                <Th>{te("day")}</Th>
                <Th className="text-right">{te("payments")}</Th>
                <Th className="text-right">{te("received")}</Th>
                {data.percent !== null ? <Th className="text-right">{te("share", { percent: data.percent })}</Th> : null}
              </tr>
            </thead>
            <tbody>
              {data.days.map((d) => (
                <tr key={`${d.day}-${d.currency}`}>
                  <Td>{dayLabel(d.day)}</Td>
                  <Td label={te("payments")} className="text-right tabular-nums">{d.payments}</Td>
                  <Td label={te("received")} className="text-right tabular-nums">{money(d.net, d.currency)}</Td>
                  {data.percent !== null ? (
                    <Td label={te("share", { percent: data.percent })} className="text-right tabular-nums">
                      {money((d.net * BigInt(data.percent)) / 100n, d.currency)}
                    </Td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </Table>
        )}
      </Card>
      {adjustments.length ? (
        <Card>
          <CardHeader title={t("payouts.mineTitle")} />
          <ul className="divide-y divide-border">
            {adjustments.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-2.5 text-[0.875rem] sm:px-6">
                <span className="min-w-0">
                  <span className="font-medium">{t(`payouts.kind.${a.kind}`)}</span> · {monthName(a.month)}
                  <span className="block break-words text-[0.78125rem] text-text-3">{a.reason}</span>
                </span>
                <span className="font-semibold tabular-nums">{a.kind === "FINE" ? "−" : "+"}{money(a.amountMinor, a.currency)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}
