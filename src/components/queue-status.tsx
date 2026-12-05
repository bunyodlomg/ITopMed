import type { ReactNode } from "react";
import { cx } from "./ui/primitives";

/**
 * One colour per place in the day's queue, the same on every queue screen, so a
 * glance tells who is where: in the doctor's room (blue), waiting / next
 * (amber), finished (green), booked but not here yet (grey), no-show or
 * cancelled (muted). Text tokens on their own soft tint (WCAG AA in both themes).
 */
export type QueueGroup = "inRoom" | "waiting" | "booked" | "done" | "other";

export const QUEUE_TONE: Record<QueueGroup, { tile: string; text: string; dot: string; edge: string }> = {
  inRoom: { tile: "bg-accent-soft text-accent", text: "text-accent", dot: "bg-accent", edge: "border-l-accent" },
  waiting: { tile: "bg-warning-soft text-warning", text: "text-warning", dot: "bg-warning", edge: "border-l-warning" },
  booked: { tile: "bg-sunken text-text-2", text: "text-text-2", dot: "bg-text-3", edge: "border-l-transparent" },
  done: { tile: "bg-success-soft text-success", text: "text-success", dot: "bg-success", edge: "border-l-success" },
  other: { tile: "bg-sunken text-text-3", text: "text-text-3", dot: "bg-danger", edge: "border-l-transparent" },
};

/** The queue number as a large coloured tile (a dot when the visit has no number). */
export function QueueNumber({ n, group, size = "md", label }: { n: number | null | undefined; group: QueueGroup; size?: "md" | "lg"; label?: string }) {
  return (
    <span
      className={cx(
        "grid shrink-0 place-items-center rounded-[16px] font-extrabold leading-none tracking-[-0.03em] tabular-nums",
        size === "lg" ? "size-16 text-[1.875rem]" : "size-14 text-[1.5rem]",
        QUEUE_TONE[group].tile,
      )}
    >
      <span aria-hidden={label ? true : undefined}>{n ?? "·"}</span>
      {label ? <span className="sr-only">{label}</span> : null}
    </span>
  );
}

/** "Qabulda 1 · Kutmoqda 3 · Yakunlangan 5" as three coloured tiles with big numbers. */
export function QueueSummary({ items, className }: { items: { group: QueueGroup; label: string; count: number }[]; className?: string }) {
  return (
    // Flex, not three fixed thirds: in the desk's narrow side column a third is ~60px, which split
    // "Kutmoqda" and "Yakunlangan" mid-word. Each tile is at least as wide as its longest word
    // (min-width: auto, capped at the row by max-w-full); when they do not fit, a tile wraps.
    <dl className={cx("flex flex-wrap gap-1.5", className)}>
      {items.map((it) => (
        <div key={it.group} className={cx("max-w-full flex-1 rounded-[18px] px-2.5 py-2.5", QUEUE_TONE[it.group].tile)}>
          <dt className="break-words text-[0.78125rem] font-semibold leading-tight">{it.label}</dt>
          <dd className="text-[1.75rem] font-extrabold leading-tight tracking-[-0.03em] tabular-nums">{it.count}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A group heading: coloured dot, plain-case name, count. */
export function QueueGroupHeading({ group, count, children }: { group: QueueGroup; count: number; children: ReactNode }) {
  return (
    <h3 className="flex items-center gap-2 px-4 py-2.5 text-[0.875rem] font-semibold sm:px-6">
      <span aria-hidden className={cx("size-2.5 shrink-0 rounded-full", QUEUE_TONE[group].dot)} />
      <span className={QUEUE_TONE[group].text}>{children}</span>
      <span className={cx("ml-auto grid min-w-7 place-items-center rounded-full px-2 text-[0.8125rem] font-bold tabular-nums", QUEUE_TONE[group].tile)}>{count}</span>
    </h3>
  );
}
