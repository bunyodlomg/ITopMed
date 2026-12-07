import type { KeyboardEvent } from "react";
import { SEGMENT_SHAPES, WALL_SCORES, parseSegments, wmsi, type WallScore } from "@/lib/wall-motion";

/** Fill and text classes per score (white text only on the solid fill). */
const FILL: Record<WallScore, string> = { 1: "fill-surface", 2: "fill-warning-soft", 3: "fill-danger-soft", 4: "fill-danger-solid" };
const INK: Record<WallScore, string> = { 1: "fill-text", 2: "fill-text", 3: "fill-danger", 4: "fill-on-accent" };
export const SWATCH: Record<WallScore, string> = { 1: "bg-surface", 2: "bg-warning-soft", 3: "bg-danger-soft", 4: "bg-danger-solid" };

export interface BullsEyeText {
  title: string;
  /** Short mark under the number: hypokinesia, akinesia, dyskinesia. */
  short: (score: 2 | 3 | 4) => string;
  /** Accessible name of one segment in its state. */
  segment: (seg: number, score: WallScore) => string;
}

/**
 * The 17-segment polar map (no hooks: the print page renders it on the server).
 * With `onCycle` every segment is a button (click, Enter or Space).
 */
export function BullsEyeSvg({ value, text, onCycle, className }: { value: string; text: BullsEyeText; onCycle?: (seg: number) => void; className?: string }) {
  const scores = parseSegments(value);
  const onKey = (seg: number) => (e: KeyboardEvent<SVGGElement>) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onCycle?.(seg);
    }
  };
  return (
    <svg viewBox="-100 -100 200 200" className={className} role={onCycle ? "group" : "img"} aria-label={text.title}>
      {SEGMENT_SHAPES.map((s) => {
        const score = scores.get(s.seg) ?? 1;
        const short = score === 1 ? "" : text.short(score);
        const name = text.segment(s.seg, score);
        return (
          <g
            key={s.seg}
            {...(onCycle
              ? { role: "button", tabIndex: 0, onClick: () => onCycle(s.seg), onKeyDown: onKey(s.seg), "aria-label": name, className: "cursor-pointer outline-none [&:focus-visible>path]:stroke-accent [&:focus-visible>path]:stroke-[3]" }
              : {})}
          >
            <title>{name}</title>
            <path d={s.path} className={`${FILL[score]} stroke-text`} strokeWidth={1.2} />
            <text x={s.labelX} y={s.labelY + (short ? -3 : 0)} textAnchor="middle" dominantBaseline="central" fontSize="11" className={`${INK[score]} select-none font-bold`}>
              {s.seg}
            </text>
            {short ? (
              <text x={s.labelX} y={s.labelY + 8} textAnchor="middle" dominantBaseline="central" fontSize="8" className={`${INK[score]} select-none font-semibold`}>
                {short}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/** The four states with their colour, and the WMSI when a segment is marked. */
export function BullsEyeLegend({ value, score, wmsiLabel }: { value: string; score: (s: WallScore) => string; wmsiLabel: (v: string) => string }) {
  const scores = parseSegments(value);
  return (
    <div className="space-y-1 text-[0.8125rem]">
      <ul className="flex flex-wrap gap-x-3 gap-y-1">
        {WALL_SCORES.map((s) => (
          <li key={s} className="flex items-center gap-1.5">
            <span aria-hidden className={`inline-block size-3 rounded-[3px] border border-text ${SWATCH[s]}`} /> {score(s)}
          </li>
        ))}
      </ul>
      {scores.size ? <p className="font-semibold">{wmsiLabel(String(wmsi(scores).toFixed(2)).replace(".", ","))}</p> : null}
    </div>
  );
}
