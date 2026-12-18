"use client";

import { History, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { buttonClass } from "./ui/primitives";

const OPEN_EVENT = "itm-history-open";

/**
 * The patient's past next to the visit: a column of its own on a wide screen
 * (always in view while the doctor writes), and on a laptop or tablet a panel
 * that slides in from the right from the "Patient history" button - so the
 * sheet keeps its full width. The panel is rendered once, in one place or the other.
 */
export function HistoryDock({ label, closeLabel, children }: { label: string; closeLabel: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, []);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const wide = window.matchMedia("(min-width: 80rem)");
    const onWide = () => wide.matches && setOpen(false);
    document.addEventListener("keydown", esc);
    wide.addEventListener("change", onWide);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", esc);
      wide.removeEventListener("change", onWide);
      document.body.style.overflow = overflow;
    };
  }, [open]);

  if (open) {
    return (
      <div className="fixed inset-0 z-50 flex justify-end xl:hidden" role="dialog" aria-modal="true" aria-label={label}>
        <button type="button" aria-label={closeLabel} tabIndex={-1} className="absolute inset-0 bg-black/30" onClick={() => setOpen(false)} />
        <div className="animate-drop relative flex h-full w-full max-w-[28rem] flex-col bg-bg shadow-pop">
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4 py-3">
            <p className="flex items-center gap-2 text-[1rem] font-semibold">
              <History aria-hidden className="size-5 text-accent" /> {label}
            </p>
            <button ref={closeRef} type="button" onClick={() => setOpen(false)} className={buttonClass("ghost", "sm")} aria-label={closeLabel}>
              <X aria-hidden className="size-5" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-3" tabIndex={0} aria-label={label}>
            {children}
          </div>
        </div>
      </div>
    );
  }
  return (
    <aside aria-label={label} className="hidden min-w-0 xl:sticky xl:top-[calc(var(--bar-h)+1rem)] xl:block xl:max-h-[calc(100dvh-var(--bar-h)-2rem)] xl:overflow-y-auto xl:pb-4" tabIndex={0}>
      {children}
    </aside>
  );
}

/** Opens the history panel (on screens where it is not already beside the visit). */
export function HistoryButton({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <button type="button" onClick={() => window.dispatchEvent(new Event(OPEN_EVENT))} className={className ?? buttonClass("primary", "sm")}>
      {children}
    </button>
  );
}
