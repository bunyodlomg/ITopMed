"use client";

import { Activity, FileText, FlaskConical, History, Pill, type LucideIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "./ui/primitives";

/** Opens one tab of the visit's tool rail from anywhere on the page (the toolbar, the patient bar). */
export const RAIL_TAB_EVENT = "itm-rail-tab";
export function openRailTab(key: string) {
  window.dispatchEvent(new CustomEvent(RAIL_TAB_EVENT, { detail: key }));
}

const ICONS: Record<string, LucideIcon> = { templates: FileText, rx: Pill, lab: FlaskConical, today: Activity, history: History };

export interface RailTab {
  key: "templates" | "rx" | "lab" | "today" | "history";
  label: string;
  /** A small count on the tab (medicines written, tests chosen…). */
  count?: number;
  content: ReactNode;
}

/**
 * The doctor's tool rail beside the paper: templates, medicines, tests, today's studies and the
 * patient's past, one tab at a time. On a wide screen it stands beside the sheet at the height of
 * the window (only its own panel scrolls, the paper never moves); on a narrow one it follows the sheet.
 * Every panel stays mounted (hidden), so what a doctor half-typed in one is still there.
 * The rail clips (overflow: clip) rather than hides its overflow: a hidden-overflow box can still be
 * scrolled by the browser when a ticked box inside takes focus, which pushed the tabs out of sight
 * and left an empty strip at the bottom. Only the panel itself scrolls.
 */
export function WorkRail({ tabs, initial, label, className }: { tabs: RailTab[]; initial: RailTab["key"]; label: string; className?: string }) {
  const [active, setActive] = useState<RailTab["key"]>(tabs.some((x) => x.key === initial) ? initial : tabs[0]!.key);
  const ref = useRef<HTMLElement>(null);
  // The app's top bar is as tall as its contents (text size, a wrapping menu): measure it, so the
  // rail (and the sheet's toolbar) stick right under it instead of sliding beneath it.
  useEffect(() => {
    const root = document.documentElement;
    const bars = [...document.querySelectorAll<HTMLElement>("[data-chrome]")].filter((el) => el.tagName !== "ASIDE");
    const measure = () => {
      const bar = bars.find((el) => el.offsetParent !== null && getComputedStyle(el).position === "sticky");
      if (bar) root.style.setProperty("--chrome-h", `${Math.ceil(bar.getBoundingClientRect().height)}px`);
    };
    measure();
    const ro = new ResizeObserver(measure);
    bars.forEach((el) => ro.observe(el));
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      root.style.removeProperty("--chrome-h");
    };
  }, []);
  // On a wide screen the rail stands still beside the sheet, so the page scrolling cannot show a control
  // in it: the page's own focus room (scroll-padding, kept for the sticky bars elsewhere) only made the
  // whole page jump when a control near the rail's foot took focus. After the browser's focus scroll the
  // page goes back where it was, and only the panel moves, enough to show the control above its save bar.
  useEffect(() => {
    const aside = ref.current;
    if (!aside) return;
    const wide = window.matchMedia("(min-width: 64rem)");
    // Where the page was before the focus scroll: the browser moves the page before it reports the
    // focus, but its scroll event comes only at the next frame, so this still holds the old place.
    let lastY = window.scrollY;
    const onScroll = () => {
      lastY = window.scrollY;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    const onFocus = (e: FocusEvent) => {
      if (!wide.matches || !(e.target instanceof HTMLElement)) return;
      const target = e.target;
      const y = lastY;
      if (window.scrollY !== y) window.scrollTo({ top: y, behavior: "instant" });
      requestAnimationFrame(() => {
        if (window.scrollY !== y) window.scrollTo({ top: y, behavior: "instant" });
        const panel = target.closest<HTMLElement>("[data-rail-panel]");
        if (!panel || panel === target) return;
        const box = (target.closest("label") ?? target).getBoundingClientRect();
        const room = panel.getBoundingClientRect();
        const foot = panel.querySelector<HTMLElement>("[data-rail-foot]");
        const footTop = foot && !foot.contains(target) ? foot.getBoundingClientRect().top : Infinity;
        const bottom = Math.min(room.bottom, footTop) - 8;
        if (box.top < room.top + 8) panel.scrollTop -= room.top + 8 - box.top;
        else if (box.bottom > bottom) panel.scrollTop += Math.min(box.bottom - bottom, box.top - room.top - 8);
      });
    };
    aside.addEventListener("focusin", onFocus);
    return () => {
      aside.removeEventListener("focusin", onFocus);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);
  useEffect(() => {
    const on = (e: Event) => {
      const key = (e as CustomEvent<string>).detail as RailTab["key"];
      if (!tabs.some((x) => x.key === key)) return;
      setActive(key);
      const el = ref.current;
      if (!el) return;
      // Below the sheet on a narrow screen: bring the rail into view.
      if (el.getBoundingClientRect().top > window.innerHeight * 0.6) el.scrollIntoView({ behavior: "smooth", block: "start" });
      requestAnimationFrame(() => el.querySelector<HTMLElement>(`#rail-tab-${key}`)?.focus());
    };
    window.addEventListener(RAIL_TAB_EVENT, on);
    return () => window.removeEventListener(RAIL_TAB_EVENT, on);
  }, [tabs]);
  const move = (dir: number) => {
    const i = tabs.findIndex((x) => x.key === active);
    const next = tabs[(i + dir + tabs.length) % tabs.length]!;
    setActive(next.key);
    ref.current?.querySelector<HTMLElement>(`#rail-tab-${next.key}`)?.focus();
  };
  return (
    <aside
      ref={ref}
      aria-label={label}
      className={cx(className, "flex min-w-0 scroll-mt-24 flex-col overflow-clip rounded-[22px] border border-border-strong bg-surface shadow-card lg:sticky lg:top-[var(--chrome-h,5.5rem)] lg:h-[calc(100dvh-var(--chrome-h,5.5rem)-2.75rem)]")}
    >
      <div role="tablist" aria-label={label} className="grid shrink-0 gap-1 border-b border-border bg-surface-2 p-1.5" style={{ gridTemplateColumns: `repeat(${tabs.length}, minmax(0, 1fr))` }}>
        {tabs.map((tab) => {
          const Icon = ICONS[tab.key] ?? FileText;
          const on = tab.key === active;
          return (
            <button
              key={tab.key}
              id={`rail-tab-${tab.key}`}
              type="button"
              role="tab"
              aria-selected={on}
              aria-controls={`rail-panel-${tab.key}`}
              tabIndex={on ? 0 : -1}
              onClick={() => setActive(tab.key)}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                  e.preventDefault();
                  move(e.key === "ArrowRight" ? 1 : -1);
                }
              }}
              className={cx(
                "flex min-h-12 min-w-0 flex-col items-center justify-center gap-0.5 rounded-[14px] px-1 text-[0.75rem] font-semibold leading-tight transition-colors",
                on ? "bg-surface text-text shadow-card" : "text-text-2 hover:bg-surface/60 hover:text-text",
              )}
            >
              <span className="relative grid w-11 place-items-center">
                <Icon aria-hidden className={cx("size-[1.125rem] shrink-0", on && "text-accent")} />
                {tab.count ? (
                  <span className="absolute right-0 -top-1.5 grid h-[1.125rem] min-w-[1.125rem] place-items-center rounded-full bg-accent-solid px-1 text-[0.625rem] font-bold tabular-nums text-on-accent">{tab.count}</span>
                ) : null}
              </span>
              <span className="max-w-full truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>
      {tabs.map((tab) => (
        <div
          key={tab.key}
          id={`rail-panel-${tab.key}`}
          role="tabpanel"
          aria-labelledby={`rail-tab-${tab.key}`}
          hidden={tab.key !== active}
          tabIndex={0}
          data-rail-panel
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 focus-visible:outline-none sm:p-4"
        >
          {tab.content}
        </div>
      ))}
      {/* Each tab's own foot (its save buttons, put here by the tab's content): it never scrolls and never covers a row. */}
      {tabs.map((tab) => (
        <div key={`foot-${tab.key}`} id={`rail-foot-${tab.key}`} hidden={tab.key !== active} className="shrink-0 border-t border-border bg-surface px-3 py-3 empty:hidden sm:px-4" />
      ))}
    </aside>
  );
}
