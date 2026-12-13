import { labNorm } from "@/lib/lab-norm";
import { TONE_CLASS, TONE_MARK } from "@/lib/vital-norms";

type Tr = (key: string, values?: Record<string, string | number>) => string;

export interface LabRow {
  test: string;
  analyte: string;
  value: string;
  unit: string;
  refLow: string | null;
  refHigh: string | null;
  flag: "NORMAL" | "LOW" | "HIGH";
}

/**
 * The visit's lab results on the visit paper itself (no separate sheet): one table, grouped by test,
 * each value in a pill coloured like the measurements table - blue below the range, red above it,
 * plain when normal - with its arrow and the range beside it, so colour is never the only cue and a
 * value out of range is the first thing the eye finds. `t` speaks the paper's language.
 */
export function LabResultsPanel({ rows, t, decimal = "," }: { rows: LabRow[]; t: Tr; decimal?: string }) {
  if (!rows.length) return null;
  const dec = (v: string) => (decimal === "," ? v.replace(/\./g, ",") : v);
  const tests = [...new Set(rows.map((r) => r.test))];
  const out = rows.filter((r) => r.flag !== "NORMAL").length;
  return (
    <section aria-label={t("clinic.paperLabs.title")} className="lab-panel break-inside-avoid overflow-hidden rounded-[10px] border border-border-strong [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
      <table className="w-full border-collapse text-[0.75rem] leading-tight">
        <caption className="bg-accent-soft px-2 py-1 text-left text-[0.71875rem] font-bold uppercase tracking-[0.05em] text-accent">
          {t("clinic.paperLabs.title")}
          {out ? <span className="ml-2 font-semibold normal-case tracking-normal text-danger">· {t("clinic.paperLabs.outOfRange", { count: out })}</span> : null}
        </caption>
        <thead>
          <tr className="border-b border-border text-[0.65625rem] uppercase tracking-[0.03em] text-text-2">
            <th scope="col" className="px-2 py-0.5 text-left font-semibold">{t("clinic.paperLabs.analyte")}</th>
            <th scope="col" className="px-1 py-0.5 text-right font-semibold">{t("clinic.paperLabs.value")}</th>
            <th scope="col" className="px-2 py-0.5 text-right font-semibold">{t("clinic.paperLabs.norm")}</th>
          </tr>
        </thead>
        {tests.map((test) => (
          <tbody key={test}>
            {tests.length > 1 || rows.length > 1 ? (
              <tr className="bg-surface-2">
                <th scope="colgroup" colSpan={3} className="px-2 py-[2px] text-left text-[0.6875rem] font-bold">
                  {test}
                </th>
              </tr>
            ) : null}
            {rows
              .filter((r) => r.test === test)
              .map((r, i) => {
                const tone = r.flag === "LOW" ? "low" : r.flag === "HIGH" ? "high" : null;
                return (
                  <tr key={`${r.analyte}-${i}`} className="border-b border-border last:border-b-0">
                    <th scope="row" className={`px-2 py-[2px] text-left align-middle ${tone ? "font-semibold" : "font-medium"}`}>
                      {r.analyte}
                      {tone ? <span className={`ml-1 text-[0.65625rem] font-semibold ${tone === "low" ? "text-accent" : "text-danger"}`}>{t(tone === "low" ? "clinic.paperLabs.low" : "clinic.paperLabs.high")}</span> : null}
                    </th>
                    <td className="px-1 py-[2px] text-right align-middle">
                      <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[6px] px-1.5 py-px tabular-nums ${tone ? `font-bold ${TONE_CLASS[tone]}` : "font-semibold"}`}>
                        {tone ? <span aria-hidden className="text-[0.5rem]">{TONE_MARK[tone === "low" ? "low" : "high"]}</span> : null}
                        {dec(r.value)}
                        {r.unit ? <span className="text-[0.5625rem] font-normal opacity-80">{r.unit}</span> : null}
                      </span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-[2px] text-right align-middle tabular-nums text-text-2">{labNorm(r, dec)}</td>
                  </tr>
                );
              })}
          </tbody>
        ))}
      </table>
    </section>
  );
}
