import type { ReactNode } from "react";
import { cx } from "./ui/primitives";

/**
 * One colour per place in the day's queue, the same on every queue screen, so a
 * glance tells who is where: in the doctor's room (blue), waiting / next
 * (amber), finished (green), booked but not here yet (grey), no-show or
 * cancelled (muted). Text tokens on their own soft tint (WCAG AA in both themes).
 */
export type QueueGroup = "inRoom" | "waiting" | "booked" | "done" | "other";

export const QUEUE_TONE: Record<QueueGroup, { tile: string; text: string; dot: string; edge: string; line: string }> = {
  inRoom: { tile: "bg-accent-soft text-accent", text: "text-accent", dot: "bg-accent", edge: "border-l-accent", line: "border-accent/20" },
  waiting: { tile: "bg-warning-soft text-warning", text: "text-warning", dot: "bg-warning", edge: "border-l-warning", line: "border-warning/20" },
  booked: { tile: "bg-sunken text-text-2", text: "text-text-2", dot: "bg-text-3", edge: "border-l-border-strong", line: "border-border" },
  done: { tile: "bg-success-soft text-success", text: "text-success", dot: "bg-success", edge: "border-l-success", line: "border-success/20" },
  other: { tile: "bg-sunken text-text-3", text: "text-text-3", dot: "bg-danger", edge: "border-l-border-strong", line: "border-border" },
};

/** The queue number as a large coloured tile (a dot when the visit has no number). */
export function QueueNumber({ n, group, size = "md", label }: { n: number | null | undefined; group: QueueGroup; size?: "sm" | "md" | "lg"; label?: string }) {
  return (
    <span
      className={cx(
        "grid shrink-0 place-items-center rounded-[8px] font-bold leading-none tabular-nums",
        size === "lg" ? "size-14 text-[1.625rem]" : size === "sm" ? "size-9 text-[1rem]" : "size-12 text-[1.25rem]",
        QUEUE_TONE[group].tile,
      )}
    >
      <span aria-hidden={label ? true : undefined}>{n ?? "·"}</span>
      {label ? <span className="sr-only">{label}</span> : null}
    </span>
  );
}

/** "Qabulda 1 · Kutmoqda 3 · Yakunlangan 5" as three coloured tiles with big numbers. */
export function QueueSummary({ items, className, roomy }: { /** On a full page: more air and a wider gap. */ roomy?: boolean; items: { group: QueueGroup; label: string; count: number }[]; className?: string }) {
  return (
    // Flex, not three fixed thirds: in the desk's narrow side column a third is ~60px, which split
    // "Kutmoqda" and "Yakunlangan" mid-word. Each tile is at least as wide as its longest word
    // (min-width: auto, capped at the row by max-w-full); when they do not fit, a tile wraps.
    <dl className={cx("flex flex-wrap", roomy ? "gap-2 sm:gap-4" : "gap-2", className)}>
      {items.map((it) => (
        <div key={it.group} className={cx("max-w-full flex-1 rounded-[10px] border", roomy ? "px-3 py-3 sm:px-4" : "px-3 py-2", QUEUE_TONE[it.group].tile, QUEUE_TONE[it.group].line)}>
          <dt className="break-words text-[0.75rem] font-medium leading-tight">{it.label}</dt>
          <dd className="mt-1 text-[1.375rem] font-bold leading-none tabular-nums">{it.count}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A group heading: coloured dot, plain-case name, count. */
export function QueueGroupHeading({ group, count, children }: { group: QueueGroup; count: number; children: ReactNode }) {
  return (
    <h3 className="flex items-center gap-2 bg-surface-2 px-4 py-2.5 text-[0.875rem] font-semibold">
      <span aria-hidden className={cx("size-2 shrink-0 rounded-full", QUEUE_TONE[group].dot)} />
      <span>{children}</span>
      <span className={"ml-auto grid h-5 min-w-6 place-items-center rounded-full border border-border bg-surface px-1.5 text-[0.75rem] font-medium tabular-nums text-text-2"}>{count}</span>
    </h3>
  );
}
