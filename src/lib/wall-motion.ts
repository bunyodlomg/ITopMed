/**
 * Left-ventricular regional wall motion on the 17-segment model (AHA 2002,
 * Cerqueira MD et al., Circulation 2002;105:539-542), the chart the echo doctor
 * keeps beside the machine. Scores as in the ASE recommendations (Lang RM et al.,
 * J Am Soc Echocardiogr 2015;28:1-39): 1 normal, 2 hypokinesia, 3 akinesia,
 * 4 dyskinesia; WMSI = sum of the 17 scores / 17.
 *
 * Stored in a template field as "7:2,13:3" (only the segments that are not normal),
 * so a blank opts in simply by having the field `lvSegments`; its words go to the
 * field `wallMotion` when the blank has one.
 */

export type WallScore = 1 | 2 | 3 | 4;
export const WALL_SCORES: readonly WallScore[] = [1, 2, 3, 4];
export const SEGMENT_COUNT = 17;
export const SEGMENTS_KEY = "lvSegments";
export const WALL_MOTION_KEY = "wallMotion";

/** "7:2,13:3" -> {7: 2, 13: 3}; anything unreadable is ignored. */
export function parseSegments(value: string | undefined): Map<number, WallScore> {
  const out = new Map<number, WallScore>();
  for (const part of (value ?? "").split(/[,;\s]+/)) {
    const m = /^(\d{1,2}):([1-4])$/.exec(part.trim());
    if (!m) continue;
    const seg = Number(m[1]);
    const score = Number(m[2]) as WallScore;
    if (seg >= 1 && seg <= SEGMENT_COUNT && score !== 1) out.set(seg, score);
  }
  return out;
}

export function segmentsValue(scores: Map<number, WallScore>): string {
  return [...scores.entries()]
    .filter(([, s]) => s !== 1)
    .sort(([a], [b]) => a - b)
    .map(([seg, s]) => `${seg}:${s}`)
    .join(",");
}

/** Wall motion score index over the 17 segments (unmarked = normal). */
export function wmsi(scores: Map<number, WallScore>): number {
  let sum = 0;
  for (let seg = 1; seg <= SEGMENT_COUNT; seg++) sum += scores.get(seg) ?? 1;
  return Math.round((sum / SEGMENT_COUNT) * 100) / 100;
}

/**
 * The finding in words, e.g. "Гипокинезия: 7 (ўрта олдинги), 13 (апикал олдинги). WMSI — 1,12.",
 * empty when every segment is normal. `name(n)` and `word(score)` come from the paper's language.
 */
export function wallMotionText(scores: Map<number, WallScore>, name: (seg: number) => string, word: (score: 2 | 3 | 4) => string): string {
  const parts: string[] = [];
  for (const score of [2, 3, 4] as const) {
    const segs = [...scores.entries()].filter(([, s]) => s === score).map(([seg]) => seg).sort((a, b) => a - b);
    if (segs.length) parts.push(`${word(score)}: ${segs.map((seg) => `${seg} (${name(seg)})`).join(", ")}.`);
  }
  if (!parts.length) return "";
  return `${parts.join(" ")} WMSI — ${String(wmsi(scores).toFixed(2)).replace(".", ",")}.`;
}

// ───────────── Bull's-eye geometry (viewBox -100 -100 200 200) ─────────────

export interface SegmentShape {
  seg: number;
  path: string;
  labelX: number;
  labelY: number;
}

const point = (r: number, deg: number) => {
  const a = (deg * Math.PI) / 180;
  return [Math.round(r * Math.cos(a) * 100) / 100, Math.round(-r * Math.sin(a) * 100) / 100] as const;
};

function ring(seg: number, r0: number, r1: number, from: number, to: number): SegmentShape {
  const [ax, ay] = point(r1, from);
  const [bx, by] = point(r1, to);
  const [cx, cy] = point(r0, to);
  const [dx, dy] = point(r0, from);
  const [lx, ly] = point((r0 + r1) / 2, (from + to) / 2);
  return { seg, path: `M${ax} ${ay}A${r1} ${r1} 0 0 0 ${bx} ${by}L${cx} ${cy}A${r0} ${r0} 0 0 1 ${dx} ${dy}Z`, labelX: lx, labelY: ly };
}

/**
 * The standard polar map: anterior on top, septum on the left, lateral wall on
 * the right; basal ring outside (1-6), mid (7-12), apical (13-16), apex (17) in the centre.
 */
export const SEGMENT_SHAPES: SegmentShape[] = (() => {
  const out: SegmentShape[] = [];
  // Basal 1-6 and mid 7-12: 60° each, segment 1 / 7 centred on top, going counter-clockwise.
  for (let i = 0; i < 6; i++) {
    const from = 60 + i * 60;
    out.push(ring(1 + i, 70, 94, from, from + 60));
  }
  for (let i = 0; i < 6; i++) {
    const from = 60 + i * 60;
    out.push(ring(7 + i, 46, 70, from, from + 60));
  }
  // Apical 13-16: 90° each, 13 on top, 14 septal (left), 15 inferior, 16 lateral.
  for (let i = 0; i < 4; i++) {
    const from = 45 + i * 90;
    out.push(ring(13 + i, 22, 46, from, from + 90));
  }
  out.push({ seg: 17, path: "M-22 0A22 22 0 1 0 22 0A22 22 0 1 0 -22 0Z", labelX: 0, labelY: 0 });
  return out;
})();
