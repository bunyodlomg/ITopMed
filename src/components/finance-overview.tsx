import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { Card, CardBody, CardHeader, buttonClass, cx } from "@/components/ui/primitives";
import { buckets, change, methodGroup, type MethodGroup, type Period } from "@/lib/finance-period";
import type { ClinicContext } from "@/server/auth/clinic-auth";
import { financialReport, methodTotals } from "@/server/billing/reports";

const SERIES: { key: MethodGroup; color: string }[] = [
  { key: "cash", color: "var(--chart-cash)" },
  { key: "card", color: "var(--chart-card)" },
  { key: "other", color: "var(--chart-other)" },
];

/**
 * The dashboard's money overview (finance.reports): what came in for the chosen
 * period, split into cash / card / other, compared with the same number of days
 * before; the trend per day (or month); and who/what brought it. Figures are in
 * the clinic's currency; refunds are already taken off.
 */
export async function FinanceOverview({ ctx, period, base }: { ctx: ClinicContext; period: Period; base: string }) {
  const [t, format, money] = await Promise.all([getTranslations("finance"), getFormatter(), moneyFormatter()]);
  const cur = ctx.tenant.currency;
  const [fin, prev] = await Promise.all([financialReport(ctx, period.from, period.to), methodTotals(ctx, period.prevFrom, period.prevTo)]);

  const sum = (rows: { method: string; currency: string; net: bigint; count: number }[]) => {
    const g = { cash: 0n, card: 0n, other: 0n, total: 0n, count: 0 };
    for (const r of rows) {
      if (r.currency !== cur) continue;
      g[methodGroup(r.method)] += r.net;
      g.total += r.net;
      g.count += r.count;
    }
    return g;
  };
  const now = sum(fin.byMethod);
  const before = sum(prev);
  const totals = fin.totals.find((x) => x.currency === cur);
  const expenses = totals?.expenses ?? 0n;
  const share = (v: bigint) => (now.total > 0n ? Math.round((Number(v) / Number(now.total)) * 100) : 0);
  const chart = buckets(period, fin.byDayMethod.filter((r) => r.currency === cur));
  const label = (key: string) =>
    chart.unit === "day"
      ? format.dateTime(new Date(`${key}T12:00:00Z`), { day: "numeric", month: "short", timeZone: "UTC" })
      : format.dateTime(new Date(`${key}-15T12:00:00Z`), { month: "short", year: "2-digit", timeZone: "UTC" });
  const range = period.days === 1 ? label(period.from) : `${format.dateTime(new Date(`${period.from}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })} — ${format.dateTime(new Date(`${period.to}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" })}`;

  return (
    <section aria-labelledby="finance-h" className="space-y-4">
      <PeriodBar period={period} base={base} t={t} range={range} />

      <div className="grid gap-4 lg:grid-cols-12">
        {/* What came in leads; how it was paid is one line under it. */}
        <div className="@container bg-hero flex min-w-0 flex-col justify-between gap-6 rounded-[var(--radius-card)] p-5 text-on-hero shadow-hero sm:p-6 lg:col-span-7">
          <div>
            <p className="text-[0.90625rem] font-medium">{t("total")}</p>
            <p className="mt-2 text-[clamp(1.75rem,9cqi,2.75rem)] font-semibold leading-[1.1] tracking-[-0.03em] tabular-nums [overflow-wrap:anywhere]">{money(now.total, cur)}</p>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-[0.84375rem]">
              {deltaHero(change(now.total, before.total))}
              <span>{t("payments", { count: now.count })}</span>
            </p>
          </div>
          <div>
            <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full bg-white/20">
              {now.total > 0n ? SERIES.map((s) => (now[s.key] > 0n ? <span key={s.key} className="h-full" style={{ width: `${share(now[s.key])}%`, background: s.color }} /> : null)) : null}
            </div>
            <dl className="mt-3 grid gap-x-6 gap-y-2 sm:grid-cols-3">
              {SERIES.map((s) => (
                <div key={s.key} className="min-w-0">
                  <dt className="flex items-start gap-2 text-[0.78125rem]">
                    <span aria-hidden className="mt-1 size-2 shrink-0 rounded-full ring-1 ring-white/40" style={{ background: s.color }} />
                    <span className="min-w-0">{t(s.key)}</span>
                  </dt>
                  <dd className="mt-0.5 text-[1rem] font-semibold tabular-nums">{money(now[s.key], cur)}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
        <Card className="flex flex-col justify-center divide-y divide-border px-5 sm:px-6 lg:col-span-5">
          <Figure label={t("expenses")} value={money(expenses, cur)} />
          <Figure label={t("profit")} hint={t("profitHint")} value={money(now.total - expenses, cur)} tone={now.total - expenses < 0n ? "text-danger" : "text-success"} />
          <Figure label={t("debt")} hint={t("debtHint")} value={money(totals?.outstanding ?? 0n, cur)} />
        </Card>
      </div>

      <Card>
        <CardHeader title={t("chartTitle")} description={t(chart.unit === "day" ? "chartByDay" : "chartByMonth")} />
        <CardBody>
          {now.total === 0n && chart.items.every((b) => b.cash + b.card + b.other === 0n) ? (
            <p className="text-[0.875rem] text-text-2">{t("empty")}</p>
          ) : (
            <StackedBars
              legend={false}
              caption={t("chartTitle")}
              names={{ cash: t("cash"), card: t("card"), other: t("other"), total: t("totalShort"), table: t("table") }}
              items={chart.items.map((b) => ({ ...b, label: label(b.key), money: (v: bigint) => money(v, cur) as unknown as string }))}
            />
          )}
        </CardBody>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Ranked title={t("doctorsTitle")} empty={t("empty")} rows={fin.byDoctor.filter((d) => d.currency === cur).slice(0, 5).map((d) => ({ key: d.doctor, label: d.doctor, value: money(d.amount, cur), sub: t("invoices", { count: d.invoices }) }))} />
        <Ranked title={t("servicesTitle")} empty={t("empty")} rows={fin.byService.filter((s) => s.currency === cur).slice(0, 5).map((s) => ({ key: s.service, label: s.service, value: money(s.amount, cur), sub: t("qty", { count: s.quantity }) }))} />
      </div>

      <div className="flex justify-end">
        <Link href={`${base}/reports?from=${period.from}&to=${period.to}`} className={buttonClass("secondary", "sm")}>
          {t("fullReport")}
        </Link>
      </div>
    </section>
  );
}

function Figure({ label, value, hint, tone }: { label: string; value: string; hint?: string; tone?: string }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-4">
      <p className="min-w-0 text-[0.90625rem] font-medium">
        {label}
        {hint ? <span className="block text-[0.78125rem] font-normal text-text-3">{hint}</span> : null}
      </p>
      <p className={`text-[1.25rem] font-semibold tracking-[-0.01em] tabular-nums ${tone ?? ""}`}>{value}</p>
    </div>
  );
}

function deltaHero(c: ReturnType<typeof change>) {
  if (!c) return undefined;
  return (
    <span className="rounded-[8px] bg-white/20 px-1.5 py-0.5 font-semibold">
      {c.direction === "down" ? "↓" : c.direction === "up" ? "↑" : "→"} {c.value}%
    </span>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<"finance">>>;

/** Presets as links (works without JS) and a from–to form for any range. */
function PeriodBar({ period, base, t, range }: { period: Period; base: string; t: T; range: string }) {
  const presets = ["today", "yesterday", "week", "month", "lastMonth"] as const;
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h2 id="finance-h" className="text-[1.125rem] font-semibold">{t("title")}</h2>
        <p className="text-[0.8125rem] text-text-3">
          {range} · {t("vsPrev")}
        </p>
      </div>
      <div className="flex min-w-0 flex-wrap items-end gap-2">
        <nav aria-label={t("periodLabel")} className="flex flex-wrap gap-1.5">
          {presets.map((p) => (
            <Link key={p} href={`${base}?fp=${p}`} aria-current={period.key === p ? "page" : undefined} className={buttonClass(period.key === p ? "primary" : "secondary", "sm")} scroll={false}>
              {t(`period.${p}`)}
            </Link>
          ))}
        </nav>
        <details open={period.key === "custom"} className="group/dates relative">
          <summary className={buttonClass(period.key === "custom" ? "primary" : "secondary", "sm", "list-none [&::-webkit-details-marker]:hidden")}>{t("otherDates")}</summary>
        <form method="get" action={base} className="mt-2 grid w-full grid-cols-2 items-end gap-2 rounded-[10px] border border-border bg-surface p-3 sm:absolute sm:right-0 sm:z-20 sm:w-72 sm:shadow-pop">
          <input type="hidden" name="fp" value="custom" />
          <label className="text-[0.75rem] text-text-3">
            {t("from")}
            <input type="date" name="from" required defaultValue={period.from} className="mt-0.5 block h-9 w-full min-w-0 rounded-[var(--radius-control)] border border-border-strong bg-surface px-2 text-[0.8125rem] text-text" />
          </label>
          <label className="text-[0.75rem] text-text-3">
            {t("to")}
            <input type="date" name="to" required defaultValue={period.to} className="mt-0.5 block h-9 w-full min-w-0 rounded-[var(--radius-control)] border border-border-strong bg-surface px-2 text-[0.8125rem] text-text" />
          </label>
          <button className={buttonClass(period.key === "custom" ? "primary" : "secondary", "sm", "col-span-2")}>{t("show")}</button>
        </form>
        </details>
      </div>
    </div>
  );
}

/**
 * Stacked bars (cash at the base, then card, then other), one per day or
 * month. Bars keep a slim width however few there are; with up to 7 bars each
 * shows its total above it. The legend names the colours with the period's
 * sums; each bar has a hover/focus tooltip with all three figures; the same
 * numbers are in a table (screen readers, and a "table view" toggle for everyone).
 */
export function StackedBars({
  caption,
  names,
  items,
  legend = true,
}: {
  /** Off where the same sums and colours already stand above the chart. */
  legend?: boolean;
  caption: string;
  names: Record<MethodGroup | "total" | "table", string>;
  items: { key: string; label: string; cash: bigint; card: bigint; other: bigint; money: (v: bigint) => string }[];
}) {
  const pos = (v: bigint) => (v > 0n ? v : 0n);
  const max = items.reduce((m, b) => {
    const s = pos(b.cash) + pos(b.card) + pos(b.other);
    return s > m ? s : m;
  }, 1n);
  const pct = (v: bigint) => Number((pos(v) * 10000n) / max) / 100;
  const every = items.length > 16 ? Math.ceil(items.length / 8) : 1; // keep axis labels readable
  const labelled = items.length <= 7;
  const fmt = items[0]?.money;
  const sums = SERIES.map((s) => ({ ...s, value: items.reduce((a, b) => a + b[s.key], 0n) }));
  return (
    <figure className="space-y-5">
      {legend ? <ul className="flex flex-wrap gap-2" aria-hidden>
        {sums.map((s) => (
          <li key={s.key} className="flex min-w-0 items-center gap-2 rounded-[8px] bg-sunken px-3 py-1.5 text-[0.8125rem]">
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
            <span className="text-text-2">{names[s.key]}</span>
            {fmt ? <span className="font-semibold tabular-nums">{fmt(s.value)}</span> : null}
          </li>
        ))}
      </ul> : null}
      <div className="relative">
        {/* Light guide lines at quarters of the tallest day. */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 flex h-48 flex-col justify-between">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className="border-t border-dashed border-border" />
          ))}
        </div>
        <div className={`relative flex items-end gap-1 border-b border-border sm:gap-2 ${labelled ? "h-60" : "h-48"}`} role="group" aria-label={caption}>
          {items.map((b) => {
            const total = b.cash + b.card + b.other;
            return (
              <div key={b.key} tabIndex={0} role="img" className="group relative flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-t-[8px] outline-none hover:bg-sunken/60 focus-visible:bg-sunken/60" aria-label={`${b.label}: ${b.money(total)}`}>
                {labelled && total > 0n ? <span className="mb-1.5 hidden max-w-full px-0.5 text-center text-[0.75rem] font-semibold leading-tight tabular-nums text-text sm:block">{b.money(total)}</span> : null}
                {/* 2px gaps between the colours; the whole bar is rounded. */}
                <div className="flex w-full max-w-[44px] flex-col-reverse gap-[2px] overflow-hidden rounded-[8px]">
                  {SERIES.map((s) =>
                    b[s.key] > 0n ? <div key={s.key} className="bar-grow w-full" style={{ height: `${(pct(b[s.key]) / 100) * 12}rem`, background: s.color }} /> : null,
                  )}
                </div>
                <div
                  aria-hidden
                  className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 hidden w-max max-w-[15rem] -translate-x-1/2 rounded-[10px] border border-border bg-surface px-3.5 py-2.5 text-[0.8125rem] shadow-pop group-hover:block group-focus-visible:block"
                >
                  <p className="mb-1 font-semibold">{b.label}</p>
                  {SERIES.map((s) => (
                    <p key={s.key} className="flex items-center justify-between gap-4 tabular-nums text-text-2">
                      <span className="flex items-center gap-1.5">
                        <span className="size-2 rounded-full" style={{ background: s.color }} />
                        {names[s.key]}
                      </span>
                      <span className="text-text">{b.money(b[s.key])}</span>
                    </p>
                  ))}
                  <p className="mt-1.5 flex justify-between gap-4 border-t border-border pt-1.5 font-semibold tabular-nums">
                    <span>{names.total}</span>
                    <span>{b.money(total)}</span>
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
      <div className="flex gap-1 sm:gap-2" aria-hidden>
        {items.map((b, i) => (
          <span key={b.key} className={cx("flex min-w-0 flex-1 text-[0.75rem] tabular-nums text-text-3", every > 1 && i === items.length - 1 ? "justify-end" : "justify-center")}>
            {/* A label may be wider than its bar: it stands centred under it, over the empty places beside (the last one: only to the left, the chart ends there). */}
            {i % every === 0 ? <span className={cx("whitespace-nowrap", every > 1 && i % (every * 2) !== 0 && "hidden sm:inline")}>{b.label}</span> : null}
          </span>
        ))}
      </div>
      <details>
        <summary className="cursor-pointer text-[0.8125rem] font-medium text-accent">{names.table}</summary>
        <table className="mt-2 w-full text-[0.8125rem] tabular-nums">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-border text-left text-text-3">
              <th scope="col" className="py-1 font-medium"></th>
              {SERIES.map((s) => (
                <th key={s.key} scope="col" className="py-1 text-right font-medium">{names[s.key]}</th>
              ))}
              <th scope="col" className="py-1 text-right font-medium">{names.total}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((b) => (
              <tr key={b.key} className="border-b border-border">
                <th scope="row" className="py-1 text-left font-normal">{b.label}</th>
                {SERIES.map((s) => (
                  <td key={s.key} className="py-1 text-right">{b.money(b[s.key])}</td>
                ))}
                <td className="py-1 text-right font-semibold">{b.money(b.cash + b.card + b.other)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

function Ranked({ title, rows, empty }: { title: string; rows: { key: string; label: string; value: string; sub?: string }[]; empty: string }) {
  return (
    <Card>
      <CardHeader title={title} />
      {rows.length === 0 ? (
        <CardBody>
          <p className="text-[0.875rem] text-text-2">{empty}</p>
        </CardBody>
      ) : (
        <ul className="divide-y divide-border">
          {rows.map((r) => (
            <li key={r.key} className="flex items-start justify-between gap-3 px-5 py-2.5 text-[0.875rem]">
              <span className="min-w-0">
                <span className="block [overflow-wrap:anywhere]">{r.label}</span>
                {r.sub ? <span className="block text-[0.75rem] text-text-3">{r.sub}</span> : null}
              </span>
              <span className="max-w-[55%] text-right font-semibold tabular-nums">{r.value}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
