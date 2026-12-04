import { getFormatter, getTranslations } from "next-intl/server";
import { KINDS, flag, show, vitalSeries, type Point, type Vital } from "@/lib/vital-trends";

/** A tiny line of the last readings; decorative (the numbers are in the tile and in the label). */
function Sparkline({ points, label }: { points: Point[]; label: string }) {
  const last = points.slice(-12);
  if (last.length < 2) return null;
  const vals = last.flatMap((p) => (p.v2 === undefined ? [p.v] : [p.v, p.v2]));
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  const x = (i: number) => (i / (last.length - 1)) * 100;
  const y = (v: number) => 28 - ((v - lo) / span) * 24;
  const line = (pick: (p: Point) => number | undefined) =>
    last
      .map((p, i) => [x(i), pick(p)] as const)
      .filter((pt): pt is readonly [number, number] => pt[1] !== undefined)
      .map(([a, b]) => `${a.toFixed(1)},${y(b).toFixed(1)}`)
      .join(" ");
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="mt-2 h-8 w-full text-[var(--chart-a)]" role="img" aria-label={label}>
      <polyline points={line((p) => p.v)} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      {last.some((p) => p.v2 !== undefined) ? (
        <polyline points={line((p) => p.v2)} fill="none" stroke="currentColor" strokeOpacity="0.45" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      ) : null}
    </svg>
  );
}

/**
 * The latest measurement of each kind with the change since the previous one,
 * a small trend line and a quiet flag when a value is outside the usual range,
 * so the doctor sees in one glance what moved since the last visit.
 */
export async function VitalTrends({ vitals, timeZone, compact = false }: { vitals: Vital[]; timeZone: string; compact?: boolean }) {
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const series = vitalSeries(vitals);
  const kinds = KINDS.filter((k) => series.get(k)?.length);
  if (kinds.length === 0) return <p className="text-[0.875rem] text-text-2">{t("clinic.visit.noVitals")}</p>;
  return (
    <ul className={`grid gap-3 ${compact ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-4" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3"}`}>
      {kinds.map((k) => {
        const pts = series.get(k)!;
        const cur = pts[pts.length - 1]!;
        const prev = pts.length > 1 ? pts[pts.length - 2]! : null;
        const label = t(`clinic.trend.kind.${k}`);
        const unit = k === "BP" ? t("vitalUnit.SYSTOLIC_BP") : k === "BMI" ? t("clinic.trend.bmiUnit") : t(`vitalUnit.${k}` as never);
        const value = k === "BP" ? `${show(cur.v)}/${cur.v2 !== undefined ? show(cur.v2) : "—"}` : show(cur.v);
        const delta = prev ? cur.v - prev.v : 0;
        const f = flag(k, cur);
        return (
          <li key={k} className={`min-w-0 rounded-[14px] border px-4 py-3 ${f ? "border-warning bg-warning-soft" : "border-border bg-surface"}`}>
            <p className="flex items-center justify-between gap-2 text-[0.78125rem] text-text-2">
              <span className="truncate">{label}</span>
              {f ? <span className="shrink-0 font-semibold text-warning">{t(`clinic.trend.${f}`)}</span> : null}
            </p>
            <p className="mt-0.5 text-[1.375rem] font-semibold leading-tight tabular-nums">
              {value} <span className="text-[0.75rem] font-normal text-text-3">{unit}</span>
            </p>
            <p className="text-[0.75rem] text-text-3">
              {format.dateTime(cur.at, { dateStyle: "medium", timeZone })}
              {prev && Math.abs(delta) >= 0.05 ? (
                <span className="ml-1.5 tabular-nums text-text-2">
                  {delta > 0 ? "↑" : "↓"} {show(Math.abs(delta))} {t("clinic.trend.sincePrev")}
                </span>
              ) : null}
            </p>
            <Sparkline points={pts} label={t("clinic.trend.lineLabel", { kind: label, count: Math.min(12, pts.length) })} />
          </li>
        );
      })}
    </ul>
  );
}
