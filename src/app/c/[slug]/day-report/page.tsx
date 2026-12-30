import type { ReactNode } from "react";
import { getFormatter, getTranslations } from "next-intl/server";
import { FinanceNav } from "@/components/finance-nav";
import { Letterhead } from "@/components/letterhead";
import { moneyFormatter } from "@/components/money";
import { PaperStyle } from "@/components/paper";
import { PrintButton } from "@/components/print-button";
import { PageHeader, Table, Td, Th, buttonClass, cx } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { dayReport, dayReportParts } from "@/server/billing/day-report";
import { getLetterhead } from "@/server/clinic/branding";
import { isLocalDate, todayIn } from "@/server/scheduling/time";
import { Fresh } from "@/components/fresh";

/** Coming back shows the screen at once; <Fresh /> then brings it up to date. */
export const unstable_dynamicStaleTime = 300;

/**
 * The day on one sheet (screen and A4): the cash desk, the reception, and both compared with the
 * doctors' work. Each part is shown only to the people whose work it is. No clinical content.
 */
export default async function DayReportPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ day?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  const t = await getTranslations();
  const parts = dayReportParts(ctx);
  if (!parts.cash && !parts.desk) return <p className="text-text-2">{t("errors.forbidden")}</p>;
  const sp = await searchParams;
  const tz = ctx.tenant.timezone;
  const today = todayIn(tz);
  const day = isLocalDate(sp.day) && sp.day <= today ? sp.day : today;
  const [format, money, head, r] = await Promise.all([getFormatter(), moneyFormatter(), getLetterhead(ctx), dayReport(ctx, day)]);
  const m = (v: bigint) => money(v, r.currency);
  const date = format.dateTime(new Date(`${day}T12:00:00Z`), { dateStyle: "long", timeZone: "UTC" });
  const { cash, desk, compare } = r;

  return (
    <div className="space-y-6 print:space-y-0">
      <Fresh />
      <PaperStyle width="a4" />
      <div className="print:hidden">
        <FinanceNav ctx={ctx} active="day-report" />
        <PageHeader
          title={t("dayReport.title")}
          description={t("dayReport.subtitle")}
          action={
            <div className="flex flex-wrap items-end gap-2">
              <form method="get" className="flex flex-wrap items-end gap-2">
                <label className="text-[0.75rem] text-text-2">
                  {t("dayReport.day")}
                  <input type="date" name="day" max={today} defaultValue={day} className="mt-1 block h-10 rounded-[var(--radius-control)] border border-border-strong bg-surface px-2 text-[0.875rem] text-text" />
                </label>
                <button className={buttonClass("secondary")}>{t("clinic.reports.show")}</button>
              </form>
              <PrintButton label={t("clinic.deskPrint.print")} />
            </div>
          }
        />
      </div>
      <article className="paper space-y-6">
        <div className="hidden print:block">
          <Letterhead data={head} compact />
        </div>
        <h2 className="text-[1.125rem] font-semibold tracking-[-0.02em]">
          {t("dayReport.title")} · {date}
        </h2>
        <div className="grid items-start gap-6 lg:grid-cols-2 print:grid-cols-2 print:gap-4">
          {cash ? (
            <Section title={t("dayReport.cash")} hint={t("dayReport.cashHint")}>
              <Row label={t("dayReport.patients")} value={cash.patients} />
              <Row label={t("dayReport.receivedCash")} value={m(cash.received.cash)} />
              <Row label={t("dayReport.receivedCard")} value={m(cash.received.card)} />
              <Row label={t("dayReport.receivedOther")} value={m(cash.received.other)} />
              <Row label={t("dayReport.received")} value={m(cash.receivedMinor)} strong />
              {cash.forOlderMinor > 0n ? <Row label={t("dayReport.forOlder")} value={m(cash.forOlderMinor)} sub /> : null}
              <Row label={t("dayReport.refunded")} value={cash.refundedMinor > 0n ? `−${m(cash.refundedMinor)}` : m(0n)} tone={cash.refundedMinor > 0n ? "text-warning" : undefined} strong />
              {cash.refunded.cash > 0n ? <Row label={t("dayReport.refundedCash")} value={m(cash.refunded.cash)} sub /> : null}
              {cash.refunded.card > 0n ? <Row label={t("dayReport.refundedCard")} value={m(cash.refunded.card)} sub /> : null}
              {cash.refunded.other > 0n ? <Row label={t("dayReport.refundedOther")} value={m(cash.refunded.other)} sub /> : null}
              <Row label={t("dayReport.net")} value={m(cash.receivedMinor - cash.refundedMinor)} total />
            </Section>
          ) : null}
          {desk ? (
            <Section title={t("dayReport.desk")} hint={t("dayReport.deskHint")}>
              <Row label={t("dayReport.seen")} value={desk.patients} strong />
              <Row label={t("dayReport.returning")} value={desk.returning} />
              <Row label={t("dayReport.paying")} value={desk.paying} />
              <Row label={t("dayReport.owing")} value={desk.owing} tone={desk.owing ? "text-danger" : undefined} />
              <Row label={t("dayReport.free")} value={desk.free} />
              <Row label={t("dayReport.paidSum")} value={m(desk.paidMinor)} strong />
              <Row label={t("dayReport.billedSum")} value={m(desk.billedMinor)} total />
            </Section>
          ) : null}
        </div>

        {cash && cash.byCashier.length > 1 ? (
          <Section title={t("dayReport.byCashier")} wide>
            <Table caption={t("dayReport.byCashier")}>
              <thead>
                <tr>
                  <Th>{t("dayReport.who")}</Th>
                  <Th className="text-right">{t("dayReport.received")}</Th>
                  <Th className="text-right">{t("dayReport.refunded")}</Th>
                  <Th className="text-right">{t("dayReport.net")}</Th>
                </tr>
              </thead>
              <tbody>
                {cash.byCashier.map((c, i) => (
                  <tr key={i}>
                    <Td className="font-medium">{c.name}</Td>
                    <Td label={t("dayReport.received")} className="text-right">{m(c.receivedMinor)}</Td>
                    <Td label={t("dayReport.refunded")} className="text-right">{m(c.refundedMinor)}</Td>
                    <Td label={t("dayReport.net")} className="text-right font-semibold">{m(c.receivedMinor - c.refundedMinor)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Section>
        ) : null}

        {cash?.refunds.length ? (
          <Section title={t("dayReport.refundList")} wide>
            <Table caption={t("dayReport.refundList")}>
              <thead>
                <tr>
                  <Th>{t("dayReport.time")}</Th>
                  <Th>{t("dayReport.patient")}</Th>
                  <Th>{t("dayReport.who")}</Th>
                  <Th>{t("clinic.desk.method")}</Th>
                  <Th className="text-right">{t("dayReport.sum")}</Th>
                </tr>
              </thead>
              <tbody>
                {cash.refunds.map((x) => (
                  <tr key={x.id}>
                    <Td>{format.dateTime(x.at, { timeStyle: "short", timeZone: tz })}</Td>
                    <Td className="font-medium">{x.patient}</Td>
                    <Td label={t("dayReport.who")}>{x.by}</Td>
                    <Td>{t(`paymentMethod.${x.method}` as never)}</Td>
                    <Td className="text-right font-semibold">{m(x.amountMinor)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </Section>
        ) : null}

        {compare ? (
          <Section title={t("dayReport.compare")} hint={t("dayReport.compareHint")} wide>
            <Table caption={t("dayReport.compare")}>
              <thead>
                <tr>
                  <Th>{t("dayReport.side")}</Th>
                  <Th className="text-right">{t("dayReport.patients")}</Th>
                  <Th className="text-right">{t("dayReport.services")}</Th>
                  <Th className="text-right">{t("dayReport.sum")}</Th>
                </tr>
              </thead>
              <tbody>
                {(["desk", "doctor", "cash"] as const).map((k) => (
                  <tr key={k}>
                    <Td className="font-medium">{t(`dayReport.sides.${k}`)}</Td>
                    <Td label={t("dayReport.patients")} className="text-right">{compare[k].patients}</Td>
                    <Td label={t("dayReport.services")} className="text-right">{compare[k].services}</Td>
                    <Td label={t("dayReport.sum")} className="text-right font-semibold">{m(compare[k].minor)}</Td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <div className="px-5 pb-4">
              <Row label={t("dayReport.notDone")} value={m(compare.notDoneMinor)} tone={compare.notDoneMinor > 0n ? "text-warning" : undefined} />
              <Row label={t("dayReport.credit")} value={m(compare.creditMinor)} tone={compare.creditMinor > 0n ? "text-accent" : undefined} />
              <Row label={t("dayReport.cancelled", { count: compare.cancelled.services })} value={m(compare.cancelled.minor)} />
              <Row label={t("dayReport.shiftDifference")} value={m(compare.shiftDifferenceMinor)} tone={compare.shiftDifferenceMinor !== 0n ? "text-danger" : undefined} />
              <Row label={t("dayReport.total")} value={compare.debtMinor === 0n ? t("dayReport.balanced") : m(compare.debtMinor)} tone={compare.debtMinor === 0n ? "text-success" : "text-danger"} total />
            </div>
          </Section>
        ) : null}

        {compare ? (
          <Section title={t("dayReport.differences")} hint={compare.issues.length ? t("dayReport.differencesHint") : undefined} wide>
            {compare.issues.length ? (
              <Table caption={t("dayReport.differences")}>
                <thead>
                  <tr>
                    <Th>{t("dayReport.patient")}</Th>
                    <Th>{t("dayReport.what")}</Th>
                  </tr>
                </thead>
                <tbody>
                  {compare.issues.map((x) => (
                    <tr key={x.patientId}>
                      <Td>
                        <span className="font-medium">{x.patient}</span>
                        <span className="block text-[0.78125rem] text-text-2">{x.mrn}</span>
                      </Td>
                      <Td>
                        <ul className="space-y-0.5">
                          {x.kinds.map((k) => (
                            <li key={k.kind} className={k.kind === "toReturn" ? "text-accent" : k.kind === "paidNotDone" ? "text-warning" : "text-danger"}>
                              {t(`dayReport.issue.${k.kind}`, { count: k.count })}
                              {k.minor > 0n ? <span className="font-semibold"> · {m(k.minor)}</span> : null}
                            </li>
                          ))}
                        </ul>
                      </Td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <p className="px-5 pb-5 text-[0.875rem] font-medium text-success">{t("dayReport.noDifferences")}</p>
            )}
          </Section>
        ) : null}
      </article>
    </div>
  );
}

function Section({ title, hint, wide, children }: { title: string; hint?: string; wide?: boolean; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-[var(--radius-card)] bg-surface shadow-card print:border print:border-border print:shadow-none">
      <div className="px-5 pb-2 pt-4">
        <h3 className="text-[1rem] font-semibold tracking-[-0.01em]">{title}</h3>
        {hint ? <p className="text-pretty text-[0.8125rem] text-text-2">{hint}</p> : null}
      </div>
      {wide ? children : <div className="px-5 pb-4">{children}</div>}
    </section>
  );
}

function Row({ label, value, strong, sub, total, tone }: { label: string; value: ReactNode; strong?: boolean; sub?: boolean; total?: boolean; tone?: string }) {
  return (
    <p className={cx("flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-1.5 text-[0.875rem]", sub && "pl-4 text-text-2", strong && "font-semibold", total && "mt-1 border-t border-border-strong pt-2.5 text-[1.0625rem] font-bold")}>
      <span className="min-w-0 break-words">{label}</span>
      <span className={cx("ml-auto text-right tabular-nums", tone)}>{value}</span>
    </p>
  );
}
