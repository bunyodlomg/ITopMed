"use client";

import { MoreHorizontal } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { cx } from "./primitives";

/** Keeps an opened drop-down inside the screen (a phone, a button near either edge). */
export function keepOnScreen(pane: HTMLElement | null) {
  if (!pane) return;
  pane.style.translate = "";
  const r = pane.getBoundingClientRect();
  const shift = r.left < 8 ? 8 - r.left : r.right > window.innerWidth - 8 ? window.innerWidth - 8 - r.right : 0;
  if (shift) pane.style.translate = `${shift}px 0`;
}

/**
 * "More" — the rarely used actions of a page header in one small menu, so the
 * buttons the work needs stay alone in view. A native <details> (opens without
 * JavaScript); with it, a click outside or Escape closes it. Children are links
 * or buttons; give them `moreItemClass` (primitives) for the menu's look.
 */
export function MoreMenu({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const el = ref.current;
      if (!el?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !el.contains(e.target as Node)) {
        el.open = false;
        if (e instanceof KeyboardEvent) el.querySelector("summary")?.focus();
      }
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details ref={ref} className={cx("group/more relative", className)} onToggle={(e) => e.currentTarget.open && keepOnScreen(e.currentTarget.lastElementChild as HTMLElement | null)}>
      <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1.5 rounded-full border border-border-strong bg-surface px-3.5 text-[0.875rem] font-medium text-text hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
        <MoreHorizontal aria-hidden className="size-4" />
        {label}
      </summary>
      <div className="animate-drop absolute right-0 top-[calc(100%+6px)] z-40 w-max min-w-56 max-w-[min(20rem,calc(100vw-2rem))] space-y-0.5 rounded-[16px] border border-border bg-surface p-1.5 shadow-pop [transform-origin:top_right]">{children}</div>
    </details>
  );
}
