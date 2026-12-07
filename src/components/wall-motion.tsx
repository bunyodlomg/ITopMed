"use client";

import { RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { SEGMENT_SHAPES, parseSegments, segmentsValue, type WallScore } from "@/lib/wall-motion";
import { BullsEyeLegend, BullsEyeSvg, type BullsEyeText } from "@/components/bulls-eye-svg";
import { buttonClass } from "@/components/ui/primitives";

/**
 * The doctor marks the left-ventricular segments on the 17-segment map, as on
 * the chart beside the echo machine: a click (or Enter / Space) moves a segment
 * normal → hypokinesia → akinesia → dyskinesia → normal. `onChange` gets the
 * stored value ("7:2,13:3").
 */
export function WallMotionEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslations("wallMotion");
  const text: BullsEyeText = {
    title: t("title"),
    short: (s) => t(`short.${s}` as never),
    segment: (seg, s) => t("segmentAria", { n: seg, name: t(`seg.${seg}` as never), state: t(`score.${s}` as never) }),
  };
  const cycle = (seg: number) => {
    const scores = parseSegments(value);
    const next = (((scores.get(seg) ?? 1) % 4) + 1) as WallScore;
    if (next === 1) scores.delete(seg);
    else scores.set(seg, next);
    onChange(segmentsValue(scores));
  };
  return (
    <section className="mt-5 rounded-[14px] border border-border bg-surface-2 p-3 font-sans sm:p-4" aria-labelledby="wall-motion-title">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id="wall-motion-title" className="text-[0.9375rem] font-semibold">{t("title")}</h3>
          <p className="text-[0.8125rem] text-text-2">{t("hint")}</p>
        </div>
        {value ? (
          <button type="button" onClick={() => onChange("")} className={buttonClass("ghost", "sm")}>
            <RotateCcw aria-hidden className="size-4" /> {t("clear")}
          </button>
        ) : null}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <BullsEyeSvg value={value} text={text} onCycle={cycle} className="size-[15rem] max-w-full shrink-0" />
        <div className="min-w-0 flex-1 space-y-2">
          <BullsEyeLegend value={value} score={(s) => t(`score.${s}` as never)} wmsiLabel={(v) => t("wmsi", { value: v })} />
          <ol className="grid gap-x-3 text-[0.75rem] text-text-2 sm:grid-cols-2">
            {SEGMENT_SHAPES.map((s) => (
              <li key={s.seg}>
                {s.seg}. {t(`seg.${s.seg}` as never)}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
