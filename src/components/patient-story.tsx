import { CalendarCheck2, ChevronDown, FileText, Flag, FlaskConical, HeartPulse, History, Stethoscope } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import type { PatientStory, StoryEvent } from "@/server/emr/story";
import { IntentLink as Link } from "./ui/intent-link";
import { Card, CardBody, CardHeader, Stat, cx } from "./ui/primitives";

const ICON = { visit: Stethoscope, paper: FileText, study: HeartPulse, lab: FlaskConical };
const SHOWN = 10;

/** The patient's whole path on one screen: how often they came, when, and everything that was done, newest first. */
export async function PatientPath({ story, slug, patientId, timeZone }: { story: PatientStory; slug: string; patientId: string; timeZone: string }) {
  const [t, format] = await Promise.all([getTranslations("clinic.story"), getFormatter()]);
  const { events, days } = story;
  const base = `/c/${slug}/patients/${patientId}`;
  const day = (d: string) => format.dateTime(new Date(`${d}T12:00:00Z`), { dateStyle: "medium", timeZone: "UTC" });
  const href = (e: StoryEvent) => (e.kind === "paper" ? `${base}/papers?p=${e.id}` : e.kind === "visit" ? `${base}/record?tab=visits` : `${base}/record?tab=results`);
  const count = new Map<string, number>();
  for (const d of days) count.set(d.slice(0, 7), (count.get(d.slice(0, 7)) ?? 0) + 1);
  const years = [...new Set(days.map((d) => d.slice(0, 4)))].slice(0, 6);
  const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2026, i, 15)));
  const row = (e: StoryEvent) => {
    const Icon = ICON[e.kind];
    return (
      <li key={`${e.kind}-${e.id}`}>
        <Link href={href(e)} className="flex items-start gap-3 px-5 py-3 hover:bg-surface-2 sm:px-6">
          <span className={cx("mt-0.5 grid size-8 shrink-0 place-items-center rounded-full", e.kind === "visit" ? "bg-accent-soft text-accent" : "bg-tile text-text-2")}>
            <Icon aria-hidden className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-[0.875rem] font-semibold tabular-nums">{format.dateTime(e.at, { dateStyle: "medium", timeZone })}</span>
              <span className="min-w-0 break-words text-[0.8125rem] text-text-2">{t(`kind.${e.kind}`)} · {e.title}</span>
            </span>
            {e.gist ? <span className="line-clamp-2 break-words text-[0.875rem]">{e.gist}</span> : null}
          </span>
        </Link>
      </li>
    );
  };
  if (!events.length) {
    return (
      <Card>
        <CardHeader title={t("title")} />
        <CardBody><p className="text-[0.875rem] text-text-2">{t("none")}</p></CardBody>
      </Card>
    );
  }
  return (
    <>
      {days.length ? (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)]">
          <div className="grid grid-cols-2 gap-3">
            <Stat label={t("came")} value={days.length} hint={t("cameHint")} icon={<CalendarCheck2 aria-hidden />} />
            <Stat label={t("records")} value={events.length} hint={t("recordsHint")} icon={<FileText aria-hidden />} />
            <Stat label={t("last")} value={<span className="text-[1.0625rem]">{day(days[0]!)}</span>} icon={<History aria-hidden />} />
            <Stat label={t("first")} value={<span className="text-[1.0625rem]">{day(days.at(-1)!)}</span>} icon={<Flag aria-hidden />} />
          </div>
          <Card>
            <CardHeader title={t("mapTitle")} description={t("mapHint")} />
            <CardBody>
              <table className="w-full table-fixed border-separate border-spacing-1 text-center text-[0.75rem] tabular-nums">
                <caption className="sr-only">{t("mapTitle")}</caption>
                <thead>
                  <tr className="text-text-3">
                    <td className="w-10" />
                    {months.map((m) => <th key={+m} scope="col" className="font-medium" aria-label={format.dateTime(m, { month: "long", timeZone: "UTC" })}>{m.getUTCMonth() + 1}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {years.map((y) => (
                    <tr key={y}>
                      <th scope="row" className="text-left font-semibold text-text-2">{y}</th>
                      {months.map((m) => {
                        const n = count.get(`${y}-${String(m.getUTCMonth() + 1).padStart(2, "0")}`) ?? 0;
                        return <td key={+m} className={cx("h-7 rounded-[6px] font-semibold", n === 0 ? "bg-tile" : n === 1 ? "bg-accent-soft text-accent" : "bg-accent-solid text-on-accent")}>{n || ""}</td>;
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardBody>
          </Card>
        </div>
      ) : null}
      <Card className="overflow-hidden">
        <CardHeader title={t("title")} description={t("hint")} />
        <ol className="divide-y divide-border">{events.slice(0, SHOWN).map(row)}</ol>
        {events.length > SHOWN ? (
          <details className="group border-t border-border">
            <summary className="flex min-h-12 cursor-pointer list-none items-center justify-center gap-2 text-[0.875rem] font-semibold text-accent hover:bg-surface-2 group-open:hidden [&::-webkit-details-marker]:hidden">
              {t("more", { count: events.length - SHOWN })} <ChevronDown aria-hidden className="size-4" />
            </summary>
            <ol className="divide-y divide-border">{events.slice(SHOWN).map(row)}</ol>
          </details>
        ) : null}
      </Card>
    </>
  );
}
