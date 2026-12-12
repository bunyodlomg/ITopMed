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
      className={cx(className, "flex min-w-0 scroll-mt-24 flex-col overflow-hidden rounded-[22px] border border-border-strong bg-surface shadow-card lg:sticky lg:top-[var(--chrome-h,5.5rem)] lg:h-[calc(100dvh-var(--chrome-h,5.5rem)-1rem)]")}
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
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 focus-visible:outline-none sm:p-4"
        >
          {tab.content}
        </div>
      ))}
    </aside>
  );
}
