import { ArrowDown, ArrowUp, Activity, ChevronDown, ClipboardList, FileHeart, FileText, HeartPulse, Pill, Stethoscope } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { unitKey } from "@/lib/diagnostics";
import type { PatientTimeline, StudyValue, TimelineStudy } from "@/server/emr/timeline";
import { instantToLocalDate } from "@/server/scheduling/time";
import { cx } from "./ui/primitives";

/**
 * The patient's past in one column, most useful first: standing diagnoses,
 * last medicines, pressure and weight over time, studies (latest of each kind,
 * its numbers against the previous one; a comparison table of all of them),
 * then the earlier visits. Built to be read in seconds while the patient sits there.
 */
export async function PatientHistory({ data, slug, patientId, timeZone, canPrint }: { data: PatientTimeline; slug: string; patientId: string; timeZone: string; canPrint: boolean }) {
  const [t, tv, format] = await Promise.all([getTranslations("history"), getTranslations("visitSheet"), getFormatter()]);
  const date = (d: Date) => format.dateTime(d, { dateStyle: "medium", timeZone });
  const short = (d: Date) => format.dateTime(d, { day: "numeric", month: "short", year: "2-digit", timeZone });
  const n = (x: number) => format.number(x, { maximumFractionDigits: 2 });
  const today = instantToLocalDate(new Date(), timeZone);
  const isToday = (d: Date) => instantToLocalDate(d, timeZone) === today;
  const first = data.visitCount === 0;


  return (
    <div className="space-y-3 text-[0.875rem]">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <p className="min-w-0 text-[0.8125rem] text-text-2">{first ? t(data.paperCount ? "onlyPapers" : "firstVisit", { count: data.paperCount }) : t("summary", { count: data.visitCount, date: data.firstAt ? date(data.firstAt) : "—" })}</p>
        <Link href={`/c/${slug}/patients/${patientId}/record`} className="inline-flex min-h-9 items-center gap-1.5 rounded-[8px] px-3 text-[0.8125rem] font-semibold text-accent hover:bg-accent-soft">
          <FileHeart aria-hidden className="size-4" /> {t("fullRecord")}
        </Link>
      </div>

      {data.activeDx.length ? (
        <Block icon={<Stethoscope aria-hidden className="size-4" />} title={t("dxTitle")}>
          <DxList items={data.activeDx.filter((d) => d.current || !data.activeDx.some((x) => x.current))} since={(d) => t("since", { date: date(d) })} />
          {data.activeDx.some((d) => d.current) && data.activeDx.some((d) => !d.current) ? (
            <details className="mt-2 border-t border-border pt-2">
              <summary className="cursor-pointer text-[0.8125rem] font-medium text-text-2">{t("earlierDx", { count: data.activeDx.filter((d) => !d.current).length })}</summary>
              <div className="mt-2 opacity-80">
                <DxList items={data.activeDx.filter((d) => !d.current)} since={(d) => t("since", { date: date(d) })} />
              </div>
            </details>
          ) : null}
        </Block>
      ) : null}

      {data.lastRx ? (
        <Block icon={<Pill aria-hidden className="size-4" />} title={t("rxTitle")} aside={date(data.lastRx.at)}>
          <ul className="divide-y divide-border">
            {data.lastRx.lines.map((l, i) => (
              <li key={i} className="py-1.5 first:pt-0 last:pb-0">
                <span className="block font-semibold leading-snug">{l.drug}</span>
                <span className="text-[0.8125rem] text-text-2">{[l.dose, l.frequency, l.times, l.durationDays ? t("days", { count: l.durationDays }) : null].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </Block>
      ) : null}

      {data.vitals.length ? (
        <Block icon={<HeartPulse aria-hidden className="size-4" />} title={t("vitalsTitle")}>
          <table className="w-full text-[0.8125rem] tabular-nums">
            <thead>
              <tr className="text-left text-[0.75rem] text-text-3">
                <th className="pb-1 font-medium">{t("colDate")}</th>
                <th className="pb-1 font-medium">{t("colBp")}</th>
                <th className="pb-1 font-medium">{t("colHr")}</th>
                <th className="pb-1 text-right font-medium">{t("colWeight")}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.vitals.map((v, i) => {
                const prev = data.vitals[i + 1];
                return (
                  <tr key={+v.at} className={isToday(v.at) ? "font-semibold" : undefined}>
                    <td className="py-1 pr-2 text-text-2">{isToday(v.at) ? t("today") : short(v.at)}</td>
                    <td className={cx("py-1 pr-2", (v.sys ?? 0) >= 140 || (v.dia ?? 0) >= 90 ? "text-danger" : "")}>
                      {v.sys !== null ? `${v.sys}/${v.dia ?? "—"}` : "—"} <Trend now={v.sys} before={prev?.sys ?? null} />
                    </td>
                    <td className="py-1 pr-2">{v.hr ?? "—"}</td>
                    <td className="py-1 text-right">
                      {v.weight !== null ? n(v.weight) : "—"} <Trend now={v.weight} before={prev?.weight ?? null} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Block>
      ) : null}

      {data.studies.length ? (
        <Block icon={<Activity aria-hidden className="size-4" />} title={t("studiesTitle")}>
          <StudiesList studies={data.studies} slug={slug} canPrint={canPrint} timeZone={timeZone} />
        </Block>
      ) : null}

      {data.visits.length ? (
        <Block icon={<ClipboardList aria-hidden className="size-4" />} title={t("visitsTitle")}>
          <ul className="space-y-1.5">
            {data.visits.map((v, vi) => {
              const main = v.dx.find((d) => d.kind === "PRIMARY") ?? v.dx[0];
              const meds = v.rx.filter((r) => !r.cancelled).length;
              return (
                <li key={v.id}>
                  {/* The last visit is open: what was found and given then is what the doctor compares with today. */}
                  <details open={vi === 0} className="group rounded-[8px] border border-border open:bg-surface-2">
                    <summary className="flex cursor-pointer list-none items-start gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
                      <span className="w-[4.5rem] shrink-0 pt-px text-[0.78125rem] tabular-nums text-text-3">{short(v.at)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium leading-snug group-open:whitespace-normal">{main?.text ?? t("noDx")}</span>
                        <span className="block truncate text-[0.75rem] text-text-3">
                          {v.doctor}
                          {meds ? ` · ${t("medsCount", { count: meds })}` : ""}
                        </span>
                      </span>
                      <ChevronDown aria-hidden className="mt-0.5 size-4 shrink-0 text-text-3 transition-transform group-open:rotate-180" />
                    </summary>
                    <dl className="space-y-2 border-t border-border px-3 pb-3 pt-2">
                      {v.complaints.trim() ? <Item label={tv("complaints")}>{v.complaints}</Item> : null}
                      {v.examination.trim() ? <Item label={tv("examination")}>{v.examination}</Item> : null}
                      {v.dx.length ? (
                        <Item label={t("dx")}>
                          {v.dx.map((d, i) => (
                            <span key={i} className={cx("block", d.kind === "PRIMARY" && "font-semibold text-text")}>{d.text}</span>
                          ))}
                        </Item>
                      ) : null}
                      {v.rx.length ? (
                        <Item label={t("rx")}>
                          {v.rx.map((r, i) => (
                            <span key={i} className={cx("block", r.cancelled && "line-through opacity-60")}>
                              <span className="font-medium text-text">{r.drug}</span> · {r.how}
                            </span>
                          ))}
                        </Item>
                      ) : null}
                      {v.plan.trim() ? <Item label={tv("plan")}>{v.plan}</Item> : null}
                    </dl>
                  </details>
                </li>
              );
            })}
          </ul>
        </Block>
      ) : null}

      {data.papers.length ? (
        <Block icon={<FileText aria-hidden className="size-4" />} title={t("papersTitle")}>
          <ul className="space-y-1.5">
            {data.papers.map((p, i) => (
              <li key={p.id}>
                <details open={first && i === 0} className="group rounded-[8px] border border-border open:bg-surface-2">
                  <summary className="flex cursor-pointer list-none items-start gap-2 px-3 py-2 [&::-webkit-details-marker]:hidden">
                    <span className="w-[4.5rem] shrink-0 pt-px text-[0.78125rem] tabular-nums text-text-3">{short(p.at)}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium leading-snug group-open:whitespace-normal">{p.gist || p.title}</span>
                      {p.gist ? <span className="block truncate text-[0.75rem] text-text-3">{p.title}</span> : null}
                    </span>
                    <ChevronDown aria-hidden className="mt-0.5 size-4 shrink-0 text-text-3 transition-transform group-open:rotate-180" />
                  </summary>
                  <div className="border-t border-border px-3 pb-3 pt-2">
                    <p className="whitespace-pre-wrap break-words text-[0.8125rem] leading-snug text-text-2">{p.text}</p>
                  </div>
                </details>
              </li>
            ))}
          </ul>
          <Link href={`/c/${slug}/patients/${patientId}/papers`} className="mt-2 inline-flex min-h-9 items-center text-[0.8125rem] font-semibold text-accent hover:underline">{t("papersAll", { count: data.paperCount })}</Link>
        </Block>
      ) : null}
    </div>
  );
}

/**
 * Studies, the latest of each kind first, its numbers against the previous one of the same kind
 * (out-of-range ones coloured by the clinic's own norms), a table comparing up to four, and the
 * older conclusions. Used beside the visit and beside a new ECG / echo report.
 */
export async function StudiesList({ studies, slug, canPrint, timeZone, className = "space-y-3" }: { studies: TimelineStudy[]; slug: string; canPrint: boolean; timeZone: string; className?: string }) {
  const [t, tdg, format] = await Promise.all([getTranslations("history"), getTranslations("diagnostics"), getFormatter()]);
  const date = (d: Date) => format.dateTime(d, { dateStyle: "medium", timeZone });
  const n = (x: number) => format.number(x, { maximumFractionDigits: 2 });
  const today = instantToLocalDate(new Date(), timeZone);
  const isToday = (d: Date) => instantToLocalDate(d, timeZone) === today;
  // Column heads of the comparison: "15.12.24" fits four columns in the side panel.
  const numericDate = (d: Date) => format.dateTime(d, { day: "2-digit", month: "2-digit", year: "2-digit", timeZone });
  const label = (v: StudyValue) => v.label ?? tdg(`field.${v.key}` as never);
  const unit = (v: StudyValue) => (v.unit ? (v.label ? v.unit : tdg(`unit.${unitKey(v.unit)}` as never)) : "");
  // The latest study of each comparable group, with the older ones of the same group.
  const groups: { latest: TimelineStudy; older: TimelineStudy[] }[] = [];
  for (const s of studies) {
    const g = groups.find((x) => x.latest.group === s.group);
    if (g) g.older.push(s);
    else groups.push({ latest: s, older: [] });
  }
  return (
    <>
    {groups.length === 0 ? (
      <p className="text-text-3">{t("studiesNone")}</p>
    ) : (
      <ul className={className}>
        {groups.map(({ latest: s, older }) => {
          // Out-of-range and changed numbers first: what the doctor has to notice.
          const ranked = [...s.values].sort((a, b) => Number(!!b.flag) - Number(!!a.flag) || Number(changed(b)) - Number(changed(a)));
          const chips = ranked.filter((v) => typeof v.value === "number" || /^[-\d.,\s]+$/.test(String(v.value))).slice(0, 8);
          const numericKeys = [s, ...older].flatMap((x) => x.values).filter((v) => numeric(v.value) !== null);
          const keys = [...new Map(numericKeys.map((v) => [v.key, v])).values()];
          const cols = [s, ...older].slice(0, 4);
          return (
            <li key={s.id} className="rounded-[10px] border border-border p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                <p className="min-w-0 font-semibold leading-snug">{s.title}</p>
                <p className={cx("text-[0.75rem]", isToday(s.at) ? "font-semibold text-success" : "text-text-3")}>{isToday(s.at) ? t("today") : date(s.at)}</p>
              </div>
              {chips.length ? (
                <ul className="mt-2 flex flex-wrap gap-1.5">
                  {chips.map((v) => (
                    <li
                      key={v.key}
                      className={cx(
                        "rounded-[8px] border px-2 py-0.5 text-[0.78125rem] leading-snug",
                        v.flag === "high" ? "border-danger/40 bg-danger-soft text-danger" : v.flag === "low" ? "border-accent/40 bg-accent-soft text-accent" : "border-border bg-surface-2",
                      )}
                    >
                      <span className="text-text-2">{label(v)}:</span> <span className="font-semibold tabular-nums">{numeric(v.value) !== null ? n(numeric(v.value)!) : String(v.value)}</span>
                      {unit(v) ? <span className="text-text-3"> {unit(v)}</span> : null}
                      {v.previous !== null && numeric(v.value) !== null && numeric(v.value) !== v.previous ? (
                        <span className="ml-1 whitespace-nowrap text-[0.71875rem] text-text-2">
                          <Trend now={numeric(v.value)} before={v.previous} /> {t("was", { value: n(v.previous) })}
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : null}
              {s.conclusion ? <p className="mt-2 line-clamp-3 whitespace-pre-wrap leading-snug text-text-2">{s.conclusion}</p> : null}
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem]">
                {canPrint ? (
                  <Link prefetch={false} href={`/c/${slug}/diagnostics/${s.id}/print`} className="font-semibold text-accent hover:underline">
                    {tdg("print")}
                  </Link>
                ) : null}
                <span className="text-text-3">{s.by}</span>
              </div>
              {older.length && keys.length ? (
                <details className="group mt-2 border-t border-border pt-2">
                  <summary className="cursor-pointer text-[0.8125rem] font-semibold text-accent">{t("compare", { count: cols.length })}</summary>
                  <div className="mt-2 overflow-x-auto" tabIndex={0} aria-label={t("compare", { count: cols.length })}>
                    <table className="w-full text-[0.78125rem] tabular-nums">
                      <thead>
                        <tr className="text-text-3">
                          <th className="pb-1 pr-2 text-left font-medium" />
                          {cols.map((c) => (
                            <th key={c.id} className="whitespace-nowrap pb-1 pl-2 text-right font-medium">{numericDate(c.at)}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {keys.map((k) => (
                          <tr key={k.key}>
                            <th scope="row" className="py-1 pr-2 text-left font-normal text-text-2">
                              {label(k)}
                              {unit(k) ? <span className="text-text-3">, {unit(k)}</span> : null}
                            </th>
                            {cols.map((c) => {
                              const v = c.values.find((x) => x.key === k.key);
                              const x = v ? numeric(v.value) : null;
                              return (
                                <td key={c.id} className={cx("py-1 pl-2 text-right", v?.flag === "high" ? "font-semibold text-danger" : v?.flag === "low" ? "font-semibold text-accent" : "")}>
                                  {x !== null ? n(x) : "—"}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              ) : null}
              {older.length ? (
                <details className="mt-2 border-t border-border pt-2">
                  <summary className="cursor-pointer text-[0.8125rem] font-medium text-text-2">{t("older", { count: older.length })}</summary>
                  <ul className="mt-2 space-y-2">
                    {older.map((o) => (
                      <li key={o.id}>
                        <p className="text-[0.75rem] text-text-3">{date(o.at)}</p>
                        <p className="line-clamp-2 leading-snug text-text-2">{o.conclusion}</p>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </li>
          );
        })}
      </ul>
    )}
    </>
  );
}

function DxList({ items, since }: { items: PatientTimeline["activeDx"]; since: (d: Date) => string }) {
  return (
    <ul className="space-y-1.5">
      {items.map((d) => (
        <li key={d.text} className="flex items-start gap-2">
          <span aria-hidden className={cx("mt-1.5 size-2 shrink-0 rounded-full", d.kind === "PRIMARY" ? "bg-danger" : "bg-text-3")} />
          <span className="min-w-0">
            <span className={cx("block leading-snug", d.kind === "PRIMARY" && "font-semibold")}>{d.text}</span>
            <span className="text-[0.75rem] text-text-3">{since(d.since)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

function Block({ icon, title, aside, children }: { icon: ReactNode; title: string; aside?: string; children: ReactNode }) {
  return (
    <section className="rounded-[12px] bg-surface px-4 py-3 shadow-card">
      <h3 className="mb-2 flex items-center gap-2 text-[0.9375rem] font-semibold text-text">
        <span className="text-accent">{icon}</span>
        <span className="min-w-0 flex-1">{title}</span>
        {aside ? <span className="text-[0.75rem] font-normal text-text-3">{aside}</span> : null}
      </h3>
      {children}
    </section>
  );
}

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-[0.75rem] font-semibold text-text-3">{label}</dt>
      <dd className="whitespace-pre-wrap leading-snug text-text-2">{children}</dd>
    </div>
  );
}

function numeric(v: string | number): number | null {
  if (typeof v === "number") return v;
  const x = Number(v.trim().replace(",", "."));
  return v.trim() !== "" && Number.isFinite(x) ? x : null;
}

function changed(v: StudyValue) {
  const x = numeric(v.value);
  return x !== null && v.previous !== null && x !== v.previous;
}

/** An arrow for the change since the previous value; no colour - "up" is good for some numbers, bad for others. */
function Trend({ now, before }: { now: number | null; before: number | null }) {
  if (now === null || before === null || now === before) return null;
  const Icon = now > before ? ArrowUp : ArrowDown;
  return <Icon aria-hidden className="inline size-3 -translate-y-px text-text-2" />;
}
