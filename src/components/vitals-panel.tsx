import type { NormTone, VitalRow } from "@/lib/vital-norms";
import { TONE_CLASS, TONE_MARK } from "@/lib/vital-norms";

type Tr = (key: string, values?: Record<string, string | number>) => string;

const LEGEND: { tone: NormTone; key: string }[] = [
  { tone: "low", key: "legendLow" },
  { tone: "normal", key: "legendNormal" },
  { tone: "borderline", key: "legendBorderline" },
  { tone: "high", key: "legendHigh" },
];

/** Text colour of a tone for the small reading under a measurement's name. */
const TONE_TEXT: Record<NormTone, string> = { low: "text-accent", normal: "text-success", borderline: "text-warning", high: "text-danger", critical: "text-danger" };

/**
 * Today's measurements as a small table on the visit paper's right edge: the value in a coloured
 * pill (blue below the norm, green normal, yellow borderline, red above) with a mark, the usual
 * range beside it and the reading ("АГ 1-даража", "Аритмик") under the name, so the colour is
 * never the only cue. `t` speaks the paper's language; `decimal` is its separator.
 */
export function VitalsPanel({ rows, t, decimal = ",", className = "" }: { rows: VitalRow[]; t: Tr; decimal?: string; className?: string }) {
  if (!rows.length) return null;
  const num = (v: string) => (decimal === "," ? v.replace(/\./g, ",") : v);
  const unit = (r: VitalRow) => (!r.unit ? "" : r.unit === "bmi" ? t("vitalNorm.unit.bmi") : t(`vitalUnit.${r.unit}`));
  return (
    <section aria-label={t("vitalNorm.title")} className={`vitals-panel overflow-hidden rounded-[10px] border border-border-strong bg-surface [print-color-adjust:exact] [-webkit-print-color-adjust:exact] ${className}`}>
      <table className="w-full border-collapse text-[0.75rem] leading-tight">
        <caption className="bg-accent-soft px-2 py-1 text-left text-[0.71875rem] font-bold uppercase tracking-[0.05em] text-accent">{t("vitalNorm.title")}</caption>
        <thead>
          <tr className="border-b border-border text-[0.65625rem] uppercase tracking-[0.03em] text-text-2">
            <th scope="col" className="px-2 py-0.5 text-left font-semibold">{t("vitalNorm.col.param")}</th>
            <th scope="col" className="px-1 py-0.5 text-right font-semibold">{t("vitalNorm.col.value")}</th>
            <th scope="col" className="px-2 py-0.5 text-right font-semibold">{t("vitalNorm.col.norm")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-border last:border-b-0">
              <th scope="row" className="px-2 py-[3px] text-left align-middle font-medium">
                {t(`vitalNorm.row.${r.key}`)}
                {r.tone && r.level && r.value ? <span className={`block text-[0.65625rem] font-semibold ${TONE_TEXT[r.tone]}`}>{t(`vitalNorm.level.${r.level}`)}</span> : null}
              </th>
              <td className="px-1 py-[3px] text-right align-middle">
                <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[6px] px-1.5 py-px font-bold tabular-nums ${r.tone ? TONE_CLASS[r.tone] : ""}`}>
                  {r.tone ? <span aria-hidden className="text-[0.5rem]">{TONE_MARK[r.tone]}</span> : null}
                  {r.value ? num(r.value) : r.level ? t(`vitalNorm.level.${r.level}`) : ""}
                  {r.value && unit(r) ? <span className="text-[0.5625rem] font-normal opacity-80">{unit(r)}</span> : null}
                </span>
              </td>
              <td className="whitespace-nowrap px-2 py-[3px] text-right align-middle tabular-nums text-text-2">{r.norm ? t(`vitalNorm.norm.${r.norm}`) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="flex flex-wrap gap-x-2 gap-y-0.5 border-t border-border bg-surface-2 px-2 py-1 text-[0.5625rem] text-text-2">
        {LEGEND.map((l) => (
          <span key={l.tone} className="inline-flex items-center gap-1">
            <span aria-hidden className={`inline-block size-2 rounded-full ${TONE_CLASS[l.tone].split(" ")[0]} ring-1 ring-current ${TONE_TEXT[l.tone]}`} />
            {t(`vitalNorm.${l.key}`)}
          </span>
        ))}
      </p>
    </section>
  );
}
