import { IntentLink as Link } from "@/components/ui/intent-link";
import type { ReactNode } from "react";
import { cx } from "./primitives";

type Params = Record<string, string | string[] | undefined>;

/**
 * The page URL with some params changed (`undefined` removes one). Lists keep
 * their search, filters and open drawer in the URL, so every state is linkable.
 */
export function hrefWith(path: string, current: Params, changes: Record<string, string | undefined>): string {
  const next = new URLSearchParams();
  for (const [k, v] of Object.entries(current)) if (typeof v === "string" && v) next.set(k, v);
  for (const [k, v] of Object.entries(changes)) {
    if (v === undefined || v === "") next.delete(k);
    else next.set(k, v);
  }
  const qs = next.toString();
  return qs ? `${path}?${qs}` : path;
}

export interface Chip {
  label: string;
  href: string;
  active: boolean;
  count?: number;
}

/** Quick filters of a list: one row of chips, the chosen one outlined in navy. Scrolls sideways on a phone. */
export function FilterChips({ chips, label }: { chips: Chip[]; label: string }) {
  if (chips.length < 2) return null;
  return (
    <nav aria-label={label} className="scroll-quiet overflow-x-auto">
      <ul className="flex w-max gap-1.5 p-0.5">
        {chips.map((c) => (
          <li key={c.href}>
            <Link
              href={c.href}
              scroll={false}
              aria-current={c.active ? "true" : undefined}
              className={cx(
                "flex h-9 items-center gap-2 rounded-[8px] border px-3.5 text-[0.84375rem] whitespace-nowrap transition-[background-color,color] duration-[var(--dur-quick)] ease-[var(--ease-out)]",
                c.active ? "border-brand-ink bg-accent-soft font-semibold text-brand-ink" : "border-border-strong bg-surface font-medium text-text-2 hover:bg-surface-2 hover:text-text",
              )}
            >
              {c.label}
              {c.count !== undefined ? <span className={cx("tabular-nums", c.active ? "opacity-80" : "text-text-3")}>{c.count}</span> : null}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Search on the left, the page's secondary actions on the right; filters under them. */
export function Toolbar({ search, actions, filters }: { search?: ReactNode; actions?: ReactNode; filters?: ReactNode }) {
  return (
    <div className="mb-4 space-y-3">
      {search || actions ? (
        <div className="flex flex-wrap items-center gap-2">
          {search}
          {actions ? <div className="flex min-w-0 flex-wrap gap-2">{actions}</div> : null}
        </div>
      ) : null}
      {filters}
    </div>
  );
}

export interface PageTab {
  key: string;
  label: string;
  /** Something in this part waits for a decision. */
  alert?: boolean;
}

/** Parts of a long page (`?tab=`): one part at a time, each with its own address. The first tab is the bare page. */
export function PageTabs({ tabs, active, path, label }: { tabs: PageTab[]; active: string; path: string; label: string }) {
  if (tabs.length < 2) return null;
  return (
    <nav aria-label={label} className="scroll-quiet mb-5 max-w-full overflow-x-auto">
      <ul className="flex w-max gap-1 rounded-[10px] bg-sunken p-1">
        {tabs.map((x, i) => {
          const on = x.key === active;
          return (
            <li key={x.key}>
              <Link
                href={i === 0 ? path : `${path}?tab=${x.key}`}
                scroll={false}
                aria-current={on ? "page" : undefined}
                className={cx("inline-flex min-h-10 items-center gap-2 whitespace-nowrap rounded-[7px] px-4 text-[0.875rem] transition-colors", on ? "bg-surface font-semibold text-brand-ink shadow-control" : "font-medium text-text-2 hover:bg-surface/60 hover:text-text")}
              >
                {x.label}
                {x.alert ? <span aria-hidden className="size-2 rounded-full bg-warning" /> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

/** The tab named in the address, or the first one. */
export function activeTab<K extends string>(value: string | undefined, keys: readonly K[]): K {
  return keys.find((k) => k === value) ?? keys[0]!;
}
