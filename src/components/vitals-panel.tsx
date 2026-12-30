import type { NormTone, VitalRow } from "@/lib/vital-norms";
import { TONE_CLASS, TONE_MARK } from "@/lib/vital-norms";

type Tr = (key: string, values?: Record<string, string | number>) => string;

const LEGEND = ["low", "normal", "borderline", "high"] as const satisfies readonly NormTone[];

/** Text colour of a tone for the small reading under a measurement's name. */
const TONE_TEXT: Record<NormTone, string> = { low: "text-accent", normal: "text-success", borderline: "text-warning", high: "text-danger", critical: "text-danger" };

/**
 * Today's measurements as a small table on the visit paper's right edge, one line each, in the
 * doctors' usual short words (`vitalShort`: "А/Б", "АГ 1-д."): the value in a coloured
 * pill (blue below the norm, green normal, yellow borderline, red above) with a mark, the usual
 * range at the end and the reading beside the name, so the colour is
 * never the only cue. `t` speaks the paper's language; `decimal` is its separator.
 */
export function VitalsPanel({ rows, t, decimal = ",", legend = true, className = "" }: { rows: VitalRow[]; t: Tr; decimal?: string; legend?: boolean; className?: string }) {
  if (!rows.length) return null;
  const num = (v: string) => (decimal === "," ? v.replace(/\./g, ",") : v);
  // "А/Б 120/80" is read without its unit; the narrow table leaves it out.
  const unit = (r: VitalRow) => (!r.unit || r.unit === "SYSTOLIC_BP" ? "" : r.unit === "bmi" ? t("vitalNorm.unit.bmi") : t(`vitalUnit.${r.unit}`));
  return (
    <section aria-label={t("vitalNorm.title")} className={`vitals-panel overflow-hidden rounded-[8px] border border-border-strong bg-surface [print-color-adjust:exact] [-webkit-print-color-adjust:exact] ${className}`}>
      <table className="w-full border-collapse text-[0.6875rem] leading-[1.15]">
        <caption className="bg-accent-soft px-1.5 py-0.5 text-left text-[0.65625rem] font-bold uppercase tracking-[0.05em] text-accent">{t("vitalNorm.title")}</caption>
        <thead>
          <tr className="border-b border-border text-[0.5625rem] uppercase text-text-2">
            <th scope="col" className="px-1.5 py-px text-left font-semibold">{t("vitalShort.param")}</th>
            <th scope="col" className="px-0.5 py-px text-right font-semibold">{t("vitalNorm.col.value")}</th>
            <th scope="col" className="px-1.5 py-px text-right font-semibold">{t("vitalNorm.col.norm")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b border-border last:border-b-0">
              <th scope="row" className="px-1.5 py-px text-left align-middle font-medium">
                {t(`vitalShort.row.${r.key}`)}
                {r.tone && r.level && r.value ? <>{" "}<span className={`whitespace-nowrap text-[0.59375rem] font-semibold ${TONE_TEXT[r.tone]}`}>{t(`vitalShort.level.${r.level}`)}</span></> : null}
              </th>
              <td className="px-0.5 py-px text-right align-middle">
                <span className={`inline-flex items-center gap-0.5 whitespace-nowrap rounded-[4px] px-1 font-bold tabular-nums ${r.tone ? TONE_CLASS[r.tone] : ""}`}>
                  {r.tone ? <span aria-hidden className="text-[0.4375rem]">{TONE_MARK[r.tone]}</span> : null}
                  {r.value ? num(r.value) : r.level ? t(`vitalShort.level.${r.level}`) : ""}
                  {r.value && unit(r) ? <span className="text-[0.5625rem] font-normal opacity-80">{unit(r)}</span> : null}
                </span>
              </td>
              <td className="whitespace-nowrap px-1.5 py-px text-right align-middle text-[0.625rem] tabular-nums text-text-2">{r.norm === "rhythm" ? t("vitalShort.level.regular") : r.norm ? t(`vitalNorm.norm.${r.norm}`) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {legend ? <p className="flex flex-wrap gap-x-1.5 border-t border-border bg-surface-2 px-1.5 py-0.5 text-[0.53125rem] text-text-2">
        {LEGEND.map((tone) => (
          <span key={tone} className="inline-flex items-center gap-0.5">
            <span aria-hidden className={`inline-block size-1.5 rounded-full ${TONE_CLASS[tone].split(" ")[0]} ring-1 ring-current ${TONE_TEXT[tone]}`} />
            {t(`vitalShort.legend.${tone}`)}
          </span>
        ))}
      </p> : null}
    </section>
  );
}
