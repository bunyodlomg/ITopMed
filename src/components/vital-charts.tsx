import { getFormatter, getTranslations } from "next-intl/server";
import { KINDS, show, vitalSeries, type Kind, type Point, type Vital } from "@/lib/vital-trends";

/**
 * Line charts of the patient's measurements over time, one per measure (never two scales on one
 * chart): blood pressure (systolic solid, diastolic dashed, both labelled), pulse, weight, BMI,
 * SpO2, glucose, temperature. The usual range is a green band, so "rising" or "falling" and
 * "back in range" read at a glance. Lines are an SVG stretched to the box; labels and points are
 * HTML on top (rem text, never stretched); each point names its value and date on hover, and a
 * table under each chart gives the same numbers for screen readers and printing.
 */

/** The usual adult range drawn as a band (a reading aid, never a diagnosis). */
const BAND: Partial<Record<Kind, [number, number]>> = {
  HEART_RATE: [60, 90],
  SPO2: [95, 100],
  BMI: [18.5, 24.9],
  TEMPERATURE: [35.5, 37.0],
  BLOOD_GLUCOSE: [3.9, 5.5],
};

/** Blood pressure has two lines, so its usual range is two limits (upper 130, lower 85), not one band. */
const LIMITS: Partial<Record<Kind, number[]>> = { BP: [130, 85] };

export function niceTicks(lo: number, hi: number): number[] {
  const span = hi - lo || 1;
  const raw = span / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(Math.round(v * 100) / 100);
  return out;
}

function Chart({ kind, points, title, unit, fmtDate, labels }: { kind: Kind; points: Point[]; title: string; unit: string; fmtDate: (d: Date) => string; labels: { sys: string; dia: string; band: string; limit: string; date: string; value: string } }) {
  const band = BAND[kind];
  const limits = LIMITS[kind] ?? [];
  const vals = points.flatMap((p) => (p.v2 === undefined ? [p.v] : [p.v, p.v2]));
  let lo = Math.min(...vals, ...(band ? [band[0]] : []), ...limits);
  let hi = Math.max(...vals, ...(band ? [band[1]] : []), ...limits);
  const pad = (hi - lo || Math.abs(hi) || 1) * 0.12;
  lo -= pad;
  hi += pad;
  const t0 = +points[0]!.at;
  const t1 = +points[points.length - 1]!.at;
  const x = (p: Point) => (t1 === t0 ? 50 : ((+p.at - t0) / (t1 - t0)) * 100);
  const y = (v: number) => 100 - ((v - lo) / (hi - lo)) * 100;
  const path = (pick: (p: Point) => number | undefined) =>
    points
      .filter((p) => pick(p) !== undefined)
      .map((p) => `${x(p).toFixed(2)},${y(pick(p)!).toFixed(2)}`)
      .join(" ");
  const hasDia = points.some((p) => p.v2 !== undefined);
  const last = points[points.length - 1]!;
  const ticks = niceTicks(lo, hi);
  const xLabels = points.length > 2 ? [points[0]!, points[Math.floor((points.length - 1) / 2)]!, last] : points;
  const valueText = (p: Point) => (p.v2 !== undefined ? `${show(p.v)}/${show(p.v2)}` : show(p.v));
  const first = points[0]!;
  const delta = last.v - first.v;

  return (
    <figure className="min-w-0 rounded-[12px] border border-border bg-surface p-3">
      <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="text-[0.875rem] font-semibold">
          {title} <span className="font-normal text-text-3">{unit}</span>
        </span>
        <span className="text-[0.8125rem] tabular-nums text-text-2">
          {valueText(first)} → <span className="font-semibold text-text">{valueText(last)}</span>
          {points.length > 1 && delta !== 0 ? <span className="ml-1">({delta > 0 ? "+" : "−"}{show(Math.abs(delta))})</span> : null}
        </span>
      </figcaption>
      {hasDia ? (
        <p className="mb-1 flex gap-3 text-[0.6875rem] text-text-2">
          <span className="inline-flex items-center gap-1"><svg aria-hidden width="16" height="4" className="text-[var(--chart-a)]"><line x1="0" y1="2" x2="16" y2="2" stroke="currentColor" strokeWidth="2" /></svg>{labels.sys}</span>
          <span className="inline-flex items-center gap-1"><svg aria-hidden width="16" height="4" className="text-[var(--chart-a)]"><line x1="0" y1="2" x2="16" y2="2" stroke="currentColor" strokeWidth="2" strokeDasharray="4 3" /></svg>{labels.dia}</span>
          {limits.length ? <span className="inline-flex items-center gap-1"><svg aria-hidden width="16" height="4" className="text-success"><line x1="0" y1="2" x2="16" y2="2" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2 2" /></svg>{labels.limit}</span> : null}
        </p>
      ) : band ? (
        <p className="mb-1 flex gap-3 text-[0.6875rem] text-text-2"><span className="inline-flex items-center gap-1"><span aria-hidden className="inline-block h-2 w-4 rounded-[2px] bg-success-soft" />{labels.band}</span></p>
      ) : null}
      <div aria-hidden className="relative ml-9 mr-2 h-36">
        {ticks.map((v) => (
          <div key={v} className="absolute inset-x-0 border-t border-border" style={{ top: `${y(v)}%` }}>
            <span className="absolute -left-9 w-8 -translate-y-1/2 text-right text-[0.625rem] tabular-nums text-text-3">{show(v)}</span>
          </div>
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible text-[var(--chart-a)]">
          {limits.map((v) => (
            <line key={v} x1="0" x2="100" y1={y(v)} y2={y(v)} stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" className="text-success" />
          ))}
          {band ? <rect x="0" width="100" y={y(band[1])} height={Math.max(0, y(band[0]) - y(band[1]))} className="fill-success-soft" /> : null}
          <polyline points={path((p) => p.v)} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
          {hasDia ? <polyline points={path((p) => p.v2)} fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" /> : null}
        </svg>
        {points.map((p, i) => (
          <span key={i} title={`${fmtDate(p.at)}: ${valueText(p)} ${unit}`} className="group absolute -ml-2 -mt-2 grid size-4 place-items-center" style={{ left: `${x(p)}%`, top: `${y(p.v)}%` }}>
            <span className="size-2 rounded-full bg-[var(--chart-a)] ring-2 ring-surface group-hover:size-3" />
          </span>
        ))}
        {hasDia
          ? points.filter((p) => p.v2 !== undefined).map((p, i) => (
              <span key={`d${i}`} title={`${fmtDate(p.at)}: ${valueText(p)} ${unit}`} className="group absolute -ml-2 -mt-2 grid size-4 place-items-center" style={{ left: `${x(p)}%`, top: `${y(p.v2!)}%` }}>
                <span className="size-2 rounded-full border-2 border-[var(--chart-a)] bg-surface group-hover:size-3" />
              </span>
            ))
          : null}
        <span className="absolute -translate-y-full pb-1 text-[0.6875rem] font-semibold tabular-nums text-text" style={{ left: `${Math.min(x(last), 88)}%`, top: `${y(last.v)}%` }}>{show(last.v)}</span>
      </div>
      <div aria-hidden className="relative ml-9 mr-2 mt-1 h-4 text-[0.625rem] text-text-3">
        {xLabels.map((p, i) => (
          <span key={i} className={`absolute whitespace-nowrap ${i === 0 ? "" : i === xLabels.length - 1 ? "-translate-x-full" : "-translate-x-1/2"}`} style={{ left: `${x(p)}%` }}>{fmtDate(p.at)}</span>
        ))}
      </div>
      <table className="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr><th scope="col">{labels.date}</th><th scope="col">{labels.value} ({unit})</th></tr>
        </thead>
        <tbody>
          {points.map((p, i) => (
            <tr key={i}><td>{fmtDate(p.at)}</td><td>{valueText(p)}</td></tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

export async function VitalCharts({ vitals, timeZone }: { vitals: Vital[]; timeZone: string }) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const series = vitalSeries(vitals);
  const kinds = KINDS.filter((k) => (series.get(k)?.length ?? 0) >= 2);
  if (!kinds.length) return <p className="text-[0.875rem] text-text-2">{t("clinic.charts.tooFew")}</p>;
  const fmtDate = (d: Date) => format.dateTime(d, { day: "2-digit", month: "2-digit", year: "2-digit", timeZone });
  const labels = { sys: t("clinic.charts.systolic"), dia: t("clinic.charts.diastolic"), band: t("clinic.charts.band"), limit: t("clinic.charts.limit"), date: t("clinic.charts.date"), value: t("clinic.charts.value") };
  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      {kinds.map((k) => (
        <Chart
          key={k}
          kind={k}
          points={series.get(k)!.slice(-24)}
          title={k === "BP" ? t("clinic.charts.bp") : k === "BMI" ? t("vitalNorm.row.bmi") : t(`vital.${k}` as never)}
          unit={k === "BP" ? t("vitalUnit.SYSTOLIC_BP") : k === "BMI" ? t("clinic.trend.bmiUnit") : t(`vitalUnit.${k}` as never)}
          fmtDate={fmtDate}
          labels={labels}
        />
      ))}
    </div>
  );
}
