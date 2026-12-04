import { Clock, Pill } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { PCard, PChip, PEmpty, PTitle } from "@/components/patient/ui";
import { TabletFractionPicture } from "@/components/tablet-fraction";
import { rxDrugLabel } from "@/lib/rx";
import { daySchedule, nextDose, nowHmIn, parseTimes } from "@/lib/rx-schedule";
import { listMyMedicines } from "@/server/portal/medicines";
import { requirePatient } from "@/server/portal/guards";

const dmy = (d: string) => d.split("-").reverse().join(".");

/** The medicines to take now: name, how much, at what times, until when. Opened from a Telegram reminder too. */
export default async function PortalMedicinesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await requirePatient(slug);
  const [t, tp, list] = await Promise.all([getTranslations("portal.medicines"), getTranslations("patientApp"), listMyMedicines(p)]);
  const now = nowHmIn(p.tenant.timezone);
  const next = nextDose(list, now);
  const plan = daySchedule(list);
  return (
    <>
      <PTitle title={t("title")} subtitle={t("subtitle")} />
      {list.length === 0 ? (
        <PEmpty icon={<Pill aria-hidden />} text={t("none")} />
      ) : (
        <div className="space-y-3">
          {plan.length > 1 ? (
            <PCard className="space-y-3">
              <h2 className="text-[1.125rem] font-bold">{tp("dayPlan")}</h2>
              <ol className="space-y-2">
                {plan.map((s) => {
                  const isNext = next?.time === s.time;
                  const past = !next?.tomorrow && s.time < now;
                  return (
                    <li key={s.time} aria-current={isNext ? "time" : undefined} className={`flex items-start gap-3 rounded-[16px] px-3 py-2.5 ${isNext ? "bg-pa-brand-soft" : ""}`}>
                      <span className={`w-16 shrink-0 text-[1.25rem] font-bold tabular-nums ${past ? "text-pa-ink-3" : "text-pa-brand"}`}>{s.time}</span>
                      <span className={`min-w-0 pt-0.5 text-[1.0625rem] ${past ? "text-pa-ink-3" : ""}`}>
                        {s.meds.map((m) => rxDrugLabel(m)).join(", ")}
                        {isNext ? <span className="block text-[0.875rem] font-semibold text-pa-brand">{next!.tomorrow ? tp("tomorrow") : tp("nextDose")}</span> : null}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </PCard>
          ) : null}
          {list.map((m) => {
            const times = parseTimes(m.times);
            return (
              <PCard key={m.id} className="space-y-3">
                <p className="break-words text-[1.25rem] font-bold leading-snug">{rxDrugLabel(m)}</p>
                <p className="flex flex-wrap items-center gap-2 break-words text-[1.0625rem]">
                  <TabletFractionPicture dose={m.dose} />
                  <span>
                    {m.dose} · {m.frequency}
                    {m.route ? ` · ${m.route}` : ""}
                  </span>
                </p>
                {times.length ? (
                  <div className="space-y-2">
                    <p className="flex items-center gap-1.5 text-[0.9375rem] font-semibold text-pa-ink-2">
                      <Clock aria-hidden className="size-4" />
                      {tp("times")}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {times.map((time) => {
                        // The very next dose of the day stands out (filled), with its label for screen readers too.
                        const isNext = next?.med.id === m.id && next.time === time.padStart(5, "0");
                        return (
                          <span key={time} className={`rounded-[14px] px-4 py-2 text-[1.25rem] font-bold tabular-nums ${isNext ? "bg-pa-brand-solid text-white" : "bg-pa-brand-soft text-pa-brand"}`}>
                            {time}
                            {isNext ? <span className="ml-2 align-middle text-[0.8125rem] font-semibold">{tp("nextDose")}</span> : null}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ) : m.times ? (
                  <p className="text-[1rem] font-semibold">{m.times}</p>
                ) : null}
                {m.instructions ? <p className="whitespace-pre-line break-words text-[1rem] text-pa-ink-2">{m.instructions}</p> : null}
                <PChip tone="neutral">{m.open ? t("noDuration") : t("until", { date: dmy(m.until) })}</PChip>
              </PCard>
            );
          })}
        </div>
      )}
      {list.length ? (
        <PCard className="bg-warning-soft">
          <p className="text-pretty text-[1rem] font-medium text-warning">{t("note")}</p>
        </PCard>
      ) : null}
    </>
  );
}
