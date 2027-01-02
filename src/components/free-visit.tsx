import { CalendarClock, Gift, Wallet } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import type { FollowUpStatus, FreeVisit } from "@/server/billing/rules";
import { CatalogName } from "./catalog-name";
import { Badge } from "./ui/primitives";

/** A calendar day of the clinic ("2027-01-11") in the reader's language. */
export async function freeDay(day: string): Promise<string> {
  return (await getFormatter()).dateTime(new Date(`${day}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
}

/**
 * The free return visit of one patient, said before anyone asks for money: free until when and how
 * many days are left, or to pay and since when. Nothing when the clinic has the rule switched off.
 */
export async function FreeVisitCard({ status }: { status: FollowUpStatus | null }) {
  const tests = status?.free.filter((f) => !f.consultation) ?? [];
  const free = status?.free.filter((f) => f.consultation) ?? [];
  if (!status || (status.days <= 0 && !status.free.length)) return null;
  const t = await getTranslations("clinic.freeVisit");
  const { days, ended } = status;
  // ECG, echo… the owner gave a period of their own: free beside the visit, or while the visit itself is paid.
  const testLines = await Promise.all(
    tests.map(async (f) => (
      <p key={f.serviceId} className="break-words text-[0.875rem]">
        <span className="font-semibold"><CatalogName name={f.name} /></span>: {t("testLine", { until: await freeDay(f.lastDay) })}
      </p>
    )),
  );
  if (free.length) {
    const left = free[0]!.daysLeft;
    return (
      <section role="status" aria-label={t("title")} className="flex items-center gap-4 rounded-[10px] border border-success/40 bg-success-soft px-4 py-3">
        <div className="grid min-h-16 min-w-16 shrink-0 content-center justify-items-center gap-1 rounded-[10px] bg-surface px-2 text-success">
          {left > 0 ? (
            <>
              <span className="text-[1.75rem] font-bold leading-none tabular-nums">{left}</span>
              <span className="text-[0.75rem] font-medium leading-none">{t("daysUnit", { count: left })}</span>
            </>
          ) : (
            <CalendarClock aria-hidden className="size-7" />
          )}
        </div>
        <div className="min-w-0 space-y-0.5">
          <p className="flex flex-wrap items-center gap-x-2 text-[1.0625rem] font-semibold text-success">
            <Gift aria-hidden className="size-5 shrink-0" />
            {left > 0 ? t("freeTitle", { count: left }) : t("lastDayTitle")}
          </p>
          {await Promise.all(
            free.map(async (f) => (
              <p key={f.serviceId} className="break-words text-[0.875rem]">
                <span className="font-semibold"><CatalogName name={f.name} /></span>: {t("freeLine", { paid: await freeDay(f.paidOn), until: await freeDay(f.lastDay) })}
              </p>
            )),
          )}
          {testLines}
        </div>
      </section>
    );
  }
  const freeTests = tests.length ? (
    <section role="status" aria-label={t("testsTitle")} className="flex items-start gap-3 rounded-[10px] border border-success/40 bg-success-soft px-4 py-3">
      <Gift aria-hidden className="mt-0.5 size-5 shrink-0 text-success" />
      <div className="min-w-0 space-y-0.5">
        <p className="text-[0.875rem] font-semibold text-success">{t("testsTitle")}</p>
        {testLines}
      </div>
    </section>
  ) : null;
  if (days <= 0) return freeTests;
  return (
    <>
    {freeTests}
    <section role="status" aria-label={t("title")} className={`flex items-start gap-3 rounded-[10px] border px-4 py-3 ${ended ? "border-warning/40 bg-warning-soft" : "border-border bg-surface-2"}`}>
      <Wallet aria-hidden className={`mt-0.5 size-5 shrink-0 ${ended ? "text-warning" : "text-text-2"}`} />
      <div className="min-w-0 space-y-0.5 text-[0.875rem]">
        <p className={`font-semibold ${ended ? "text-warning" : ""}`}>{ended ? t("endedTitle") : t("neverTitle")}</p>
        {ended ? (
          <p className="break-words">
            <span className="font-semibold"><CatalogName name={ended.name} /></span>: {t("endedLine", { paid: await freeDay(ended.paidOn), until: await freeDay(ended.lastDay) })}
          </p>
        ) : null}
        <p>{t("rule", { count: days })}</p>
      </div>
    </section>
    </>
  );
}

/** The same in one line, for lists and queues. */
export async function FreeVisitBadge({ visits, chip }: { visits: FreeVisit[] | undefined; chip?: boolean }) {
  const first = visits?.[0];
  if (!first) return null;
  const t = await getTranslations("clinic.freeVisit");
  return (
    <Badge tone="success" chip={chip}>
      {first.daysLeft > 0 ? t("badge", { count: first.daysLeft }) : t("badgeLast")}
    </Badge>
  );
}
