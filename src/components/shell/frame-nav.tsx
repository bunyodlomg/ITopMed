"use client";

import { ChevronDown, LockKeyhole, LogOut, Moon, Sun, Printer } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { usePathname } from "next/navigation";
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocale, useTranslations } from "next-intl";
import { setLocaleAction } from "@/app/actions/preferences";
import { LOCALES, LOCALE_NATIVE_NAMES, type Locale } from "@/i18n/config";
import { cx } from "../ui/primitives";
import { Icon } from "./icon";
import type { NavGroup, NavItem } from "./nav-links";

export function isActive(item: NavItem, pathname: string) {
  return item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(item.href + "/");
}


/**
 * The soft marker behind the current link that slides to the next one on navigation
 * (eased in CSS). Without JS or before hydration the
 * current link keeps its own fill; once placed, the list gets data-pill="on" and
 * the link turns transparent over the pill. The list must be `relative` and its
 * links `relative` (so they paint above the pill) with `data-pill-item`.
 */
function NavPill({ dep }: { dep: string }) {
  const pillRef = useRef<HTMLLIElement>(null);
  const placed = useRef(false);
  useLayoutEffect(() => {
    // The list is the pill's parent (a parent's ref is not attached yet when a child's layout effect runs on mount).
    const pill = pillRef.current;
    const list = pill?.parentElement;
    if (!list || !pill) return;
    const place = (instant: boolean) => {
      const a = list.querySelector<HTMLElement>("[data-pill-item][aria-current]");
      if (!a) {
        pill.removeAttribute("data-on");
        list.removeAttribute("data-pill");
        placed.current = false;
        return;
      }
      if (instant) pill.setAttribute("data-instant", "");
      pill.style.width = `${a.offsetWidth}px`;
      pill.style.height = `${a.offsetHeight}px`;
      pill.style.transform = `translate(${a.offsetLeft}px, ${a.offsetTop}px)`;
      pill.setAttribute("data-on", "");
      list.setAttribute("data-pill", "on");
      if (instant) {
        void pill.offsetWidth; // commit the jump before transitions come back
        pill.removeAttribute("data-instant");
      }
      placed.current = true;
    };
    place(!placed.current);
    const ro = new ResizeObserver(() => place(true));
    ro.observe(list);
    return () => ro.disconnect();
  }, [dep]);
  return <li ref={pillRef} aria-hidden className="nav-pill" />;
}

/** The tab row under the header: an empty corner above the rail, then the tabs. */
function TabRow({ label, children, plain }: { label: string; children: ReactNode; /** The labelled menu stands beside the tabs: no corner to fill. */ plain?: boolean }) {
  return (
    <div data-tab-row className="flex h-11 border-t border-border">
      {plain ? <span aria-hidden className="w-60 shrink-0 border-r border-border" /> : <span aria-hidden className="w-[4.5rem] shrink-0 border-r border-border" />}
      <nav aria-label={label} className="flex min-w-0 flex-1 px-4 sm:px-6 xl:px-8">
        {children}
      </nav>
    </div>
  );
}

/** The primary screens as tabs; the current one stands on a navy line. */
export function TopNav({ items, label }: { items: NavItem[]; label: string }) {
  const pathname = usePathname();
  return (
    <TabRow label={label}>
      {/* Scrolls sideways only if long labels ever outgrow the bar (never clips). */}
      <ul data-tabs className="scroll-quiet relative flex items-center gap-1 overflow-x-auto overflow-y-hidden">
        <NavPill dep={pathname} />
        {items.map((item) => {
          const active = isActive(item, pathname);
          return (
            <li key={item.href} className="shrink-0">
              <Link href={item.href} aria-current={active ? "page" : undefined} data-pill-item className={cx(pillClass, active ? "font-semibold text-brand-ink" : "font-medium text-text-2 hover:bg-chip hover:text-text")}>
                <Icon name={item.icon} className="size-4 shrink-0" />
                {item.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </TabRow>
  );
}

/**
 * Icon button of the left rail. The name is its accessible label and appears as a
 * tooltip on hover or keyboard focus. The tooltip is portalled to <body>: the rail
 * is sticky (its own stacking context), so a tooltip inside it would slide under
 * the page. It hides on scroll and on navigation so it never lingers.
 */
export function RailTip({ label, children }: { label: string; children: (on: { onPointerEnter: (e: React.PointerEvent<HTMLElement>) => void; onPointerLeave: () => void; onFocus: (e: React.FocusEvent<HTMLElement>) => void; onBlur: () => void }) => ReactNode }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const pathname = usePathname();
  const [shownOn, setShownOn] = useState(pathname);
  if (shownOn !== pathname) {
    setShownOn(pathname);
    if (at) setAt(null);
  }
  useEffect(() => {
    if (!at) return;
    const hide = () => setAt(null);
    window.addEventListener("scroll", hide, { capture: true, passive: true });
    window.addEventListener("resize", hide);
    return () => {
      window.removeEventListener("scroll", hide, { capture: true });
      window.removeEventListener("resize", hide);
    };
  }, [at]);
  const show = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setAt({ x: r.right + 12, y: r.top + r.height / 2 });
  };
  return (
    <>
      {children({
        onPointerEnter: (e) => (e.pointerType === "mouse" ? show(e.currentTarget) : undefined),
        onPointerLeave: () => setAt(null),
        onFocus: (e) => (e.currentTarget.matches(":focus-visible") ? show(e.currentTarget) : undefined),
        onBlur: () => setAt(null),
      })}
      {at
        ? createPortal(
            <span
              aria-hidden
              style={{ left: at.x, top: at.y }}
              className="animate-tip pointer-events-none fixed z-[60] -translate-y-1/2 rounded-[8px] bg-accent-solid px-3 py-1.5 text-[0.8125rem] font-medium whitespace-nowrap text-on-accent shadow-pop"
            >
              {label}
            </span>,
            document.body,
          )
        : null}
    </>
  );
}

/** The group holding the current page (longest matching link wins); else the first group. */
export function activeGroup(items: NavItem[], groups: NavGroup[], pathname: string): string | undefined {
  // A visit belongs to the doctor's patients, wherever it was opened from.
  if (isFocusPage(pathname)) {
    const queue = items.find((i) => i.href.endsWith("/my-queue"));
    if (queue?.group) return queue.group;
  }
  let best: NavItem | undefined;
  for (const i of items) if (isActive(i, pathname) && (!best || i.href.length > best.href.length)) best = i;
  if (best?.group && groups.some((g) => g.id === best.group)) return best.group;
  // Pages outside the menu (a visit, a receipt…) belong to the section whose base path they share.
  for (const i of [...items].sort((a, b) => b.href.length - a.href.length)) {
    const root = i.href.split("/").slice(0, 4).join("/");
    if (pathname.startsWith(root + "/") && i.group) return i.group;
  }
  return groups.find((g) => items.some((i) => i.group === g.id))?.id;
}

/**
 * Sections mode, tab row: the pages of the section that holds the current page. A visit
 * leaves the row out (the paper gets the height; FocusCrumb leads back to the patients).
 */
export function SectionTopNav({ items, groups, label, wide }: { items: NavItem[]; groups: NavGroup[]; label: string; wide?: boolean }) {
  const pathname = usePathname();
  const gid = activeGroup(items, groups, pathname);
  const group = groups.find((g) => g.id === gid);
  const own = items.filter((i) => i.group === gid);
  if (isFocusPage(pathname)) return null;
  if (wide && own.length < 2) return null; // the labelled menu already names this page
  return (
    <TabRow label={group ? `${label}: ${group.label}` : label} plain={wide}>
      <FitPills items={own} pathname={pathname} />
    </TabRow>
  );
}

/** A visit being written (/c/<clinic>/encounters/<id>): one task, so the tabs step aside. */
function isFocusPage(pathname: string) {
  return /^\/c\/[^/]+\/encounters\/[^/]+$/.test(pathname);
}

/** On a visit, in place of the tabs: the way back to the patients, beside the logo. */
export function FocusCrumb({ items }: { items: NavItem[] }) {
  const pathname = usePathname();
  if (!isFocusPage(pathname)) return null;
  const to = items.find((i) => i.href.endsWith("/my-queue")) ?? items.find((i) => i.href.endsWith("/patients")) ?? items[0];
  if (!to) return null;
  return (
    <span className="flex min-w-0 items-center gap-3">
      <span aria-hidden className="h-5 w-px shrink-0 bg-border" />
      <Link href={to.href} className="truncate rounded-[6px] px-1 py-1 text-[0.9375rem] font-medium text-text hover:text-accent">
        {to.label}
      </Link>
    </span>
  );
}

const pillClass =
  "nav-tab relative flex h-11 items-center gap-2 rounded-t-[6px] px-3.5 text-[0.875rem] whitespace-nowrap transition-colors duration-150";

/**
 * The section's pages as tabs that never scroll sideways: as many as fit the
 * bar are shown (the current page always among them) and the rest wait behind
 * a "More N" pill that drops a menu. Widths are measured from an invisible copy
 * of the row, again whenever the bar changes size.
 */
function FitPills({ items, pathname }: { items: NavItem[]; pathname: string }) {
  const t = useTranslations("common");
  const box = useRef<HTMLDivElement>(null);
  const ruler = useRef<HTMLUListElement>(null);
  const [fit, setFit] = useState(items.length);
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const activeIndex = items.findIndex((i) => isActive(i, pathname));

  useLayoutEffect(() => {
    const el = box.current;
    const r = ruler.current;
    if (!el || !r) return;
    const measure = () => {
      const widths = Array.from(r.children).map((c) => (c as HTMLElement).offsetWidth);
      const more = widths.pop() ?? 0;
      const gap = 4;
      const room = el.clientWidth;
      const total = widths.reduce((a, w) => a + w + gap, -gap);
      if (total <= room) return setFit(widths.length);
      // As many named tabs as fit beside "More N" (the current page always among them).
      const active = widths[Math.max(0, activeIndex)] ?? 0;
      let used = active + gap + more;
      let n = 1;
      for (const [i, w] of widths.entries()) {
        if (i === activeIndex) continue;
        if (used + gap + w > room) break;
        used += gap + w;
        n++;
      }
      setFit(n);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // Widths change once the web font arrives: measure again then.
    void document.fonts?.ready.then(measure);
    return () => ro.disconnect();
  }, [items, activeIndex]);

  // Navigation closes the menu.
  const [seen, setSeen] = useState(pathname);
  if (seen !== pathname) {
    setSeen(pathname);
    if (open) setOpen(false);
  }
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !menu.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  // The first `fit` pages, with the current page swapped in if it would be hidden.
  let shown = items.slice(0, fit);
  if (activeIndex >= fit) shown = [...items.slice(0, Math.max(0, fit - 1)), items[activeIndex]!];
  const hidden = items.filter((i) => !shown.includes(i));

  const pill = (item: NavItem, measuring = false) => {
    const active = !measuring && isActive(item, pathname);
    return (
      <Link
        href={item.href}
        tabIndex={measuring ? -1 : undefined}
        aria-current={active ? "page" : undefined}
        data-pill-item={measuring ? undefined : true}
        className={cx(
          pillClass,
          active ? "min-w-0 font-semibold text-brand-ink" : "font-medium text-text-2 hover:bg-chip hover:text-text",
        )}
      >
        <Icon name={item.icon} className="size-4 shrink-0" />
        <span className={active ? "min-w-0 truncate" : undefined}>{item.label}</span>
      </Link>
    );
  };
  const moreLabel = t("morePages", { count: hidden.length || items.length });

  return (
    <div ref={box} className="relative flex min-w-0 flex-1 items-center">
      {/* Invisible copy of every pill (+ the More pill) for measuring. */}
      {/* Clipped wrapper: the ruler is wider than the bar on purpose, and must not widen the page (horizontal scroll). */}
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <ul ref={ruler} aria-hidden inert className="invisible absolute left-0 top-0 flex w-max gap-1">
        {items.map((i) => (
          <li key={i.href}>{pill(i, true)}</li>
        ))}
        <li>
          <span className={cx(pillClass, "font-medium")}>
            {t("morePages", { count: items.length })}
            <ChevronDown className="size-4" />
          </span>
        </li>
      </ul>
      </div>
      <ul data-tabs className="relative flex min-w-0 items-center gap-1">
        <NavPill dep={`${pathname}|${shown.length}`} />
        {shown.map((item) => (
          <li key={item.href} className={isActive(item, pathname) ? "min-w-0" : "shrink-0"}>
            {pill(item)}
          </li>
        ))}
      </ul>
      {hidden.length ? (
        <div ref={menu} className="relative ml-1 shrink-0">
          <button
            type="button"
            aria-expanded={open}
            aria-haspopup="true"
            onClick={() => setOpen((v) => !v)}
            className={cx(pillClass, "font-medium", open ? "bg-chip text-text" : "text-text-2 hover:bg-chip hover:text-text")}
          >
            {moreLabel}
            <ChevronDown aria-hidden className={cx("size-4 transition-transform duration-[var(--dur-quick)] ease-[var(--ease-out)]", open && "rotate-180")} />
          </button>
          {open ? (
            <ul className="animate-rise absolute right-0 top-[calc(100%+10px)] z-40 min-w-[240px] space-y-0.5 rounded-[10px] bg-surface p-1.5 shadow-pop">
              {hidden.map((item) => (
                <li key={item.href}>
                  <Link href={item.href} className="flex h-11 items-center gap-3 rounded-[8px] px-3.5 text-[0.875rem] font-medium text-text-2 hover:bg-chip hover:text-text">
                    <Icon name={item.icon} className="size-[18px] shrink-0" />
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Sections mode, rail: one icon per section; it opens the section's first page. */
export function SectionRail({ items, groups, label }: { items: NavItem[]; groups: NavGroup[]; label: string }) {
  const pathname = usePathname();
  const gid = activeGroup(items, groups, pathname);
  const shown = groups.filter((g) => items.some((i) => i.group === g.id));
  return (
    <nav aria-label={label}>
      <ul className="relative flex flex-col items-center gap-1.5">
        <NavPill dep={gid ?? ""} />
        {shown.map((g) => {
          const first = items.find((i) => i.group === g.id)!;
          const active = g.id === gid;
          return (
            <li key={g.id}>
              <RailTip label={g.label}>
                {(on) => (
                  <Link
                    href={first.href}
                    aria-label={g.label}
                    aria-current={active ? "true" : undefined}
                    data-pill-item
                    className={cx("relative", railButton(active ? "on" : "idle"))}
                    {...on}
                  >
                    <Icon name={g.icon ?? first.icon} className="size-5" />
                  </Link>
                )}
              </RailTip>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

const railBase =
  "grid size-10 place-items-center rounded-[8px] transition-colors duration-150";
/** One colour pair per state (two text colours in one class list would fight over CSS order). */
export function railButton(state: "idle" | "on" | "pressed" = "idle") {
  return cx(railBase, state === "on" ? "bg-accent-soft text-brand-ink" : state === "pressed" ? "bg-tile text-text" : "text-text-2 hover:bg-chip hover:text-text");
}

/** The rail's list of the remaining sections, one thin divider between groups. */
export function RailNav({ items, label }: { items: NavItem[]; label: string }) {
  const pathname = usePathname();
  if (!items.length) return null;
  return (
    <nav aria-label={label} className="flex min-h-0 flex-col">
      <ul className="scroll-quiet flex min-h-0 flex-col items-center gap-1 overflow-y-auto">
        {items.map((item, i) => {
          const active = isActive(item, pathname);
          const newGroup = i > 0 && item.group !== items[i - 1]!.group;
          return (
            <Fragment key={item.href}>
              {newGroup ? <li aria-hidden className="my-1 h-px w-6 shrink-0 bg-border-strong" /> : null}
              <li className="shrink-0">
                <RailTip label={item.label}>
                  {(on) => (
                    <Link
                      href={item.href}
                      aria-label={item.label}
                      aria-current={active ? "page" : undefined}
                      className={railButton(active ? "on" : "idle")}
                      {...on}
                    >
                      <Icon name={item.icon} className="size-5" />
                    </Link>
                  )}
                </RailTip>
              </li>
            </Fragment>
          );
        })}
      </ul>
    </nav>
  );
}

const RAIL_ICONS = { printer: Printer, sun: Sun, moon: Moon, security: LockKeyhole, signOut: LogOut } as const;

/** A rail button that submits a form (theme, sign out); works before hydration too. */
export function RailForm({ action, label, icon, field, pressed }: { action: (fd: FormData) => void | Promise<void>; label: string; icon: keyof typeof RAIL_ICONS; field?: { name: string; value: string }; pressed?: boolean }) {
  const I = RAIL_ICONS[icon];
  return (
    <form action={action}>
      {field ? <input type="hidden" name={field.name} value={field.value} /> : null}
      <RailTip label={label}>
        {(on) => (
          <button type="submit" aria-label={label} aria-pressed={pressed} className={railButton(pressed ? "pressed" : "idle")} {...on}>
            <I aria-hidden className="size-5" strokeWidth={1.75} />
          </button>
        )}
      </RailTip>
    </form>
  );
}

/** A rail link with a tooltip (account security). */
export function RailLink({ href, label, icon }: { href: string; label: string; icon: keyof typeof RAIL_ICONS }) {
  const I = RAIL_ICONS[icon];
  const pathname = usePathname();
  const active = pathname === href.split("?")[0];
  return (
    <RailTip label={label}>
      {(on) => (
        <Link href={href} aria-label={label} aria-current={active ? "page" : undefined} className={railButton(active ? "on" : "idle")} {...on}>
          <I aria-hidden className="size-5" strokeWidth={1.75} />
        </Link>
      )}
    </RailTip>
  );
}

/** Short codes on the rail button (each in its own script). */
const LOCALE_CODES: Record<Locale, string> = { "uz-Latn": "UZ", "uz-Cyrl": "ЎЗ", ru: "RU", en: "EN" };

/**
 * Language switch on the rail: a round button with the current language's code;
 * it slides out a capsule of the four languages to its right (the current one in
 * ink). Escape, a click elsewhere or a choice closes it.
 */
export function RailLanguage() {
  const t = useTranslations("common");
  const locale = useLocale() as Locale;
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [pending, start] = useTransition();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!at) return;
    panel.current?.querySelector<HTMLButtonElement>("[aria-pressed=true]")?.focus();
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        setAt(null);
        button.current?.focus();
        return;
      }
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setAt(null);
    };
    const hide = () => setAt(null);
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
      window.removeEventListener("resize", hide);
    };
  }, [at]);

  const toggle = () => {
    if (at) return setAt(null);
    const r = button.current!.getBoundingClientRect();
    setAt({ x: r.right + 14, y: r.top + r.height / 2 });
  };
  const choose = (l: Locale) => {
    setAt(null);
    if (l === locale) return;
    const fd = new FormData();
    fd.set("locale", l);
    start(async () => {
      await setLocaleAction(fd);
      // A full reload: every screen, menu and cached page comes back in the new language.
      window.location.reload();
    });
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        onClick={toggle}
        aria-label={`${t("language")}: ${LOCALE_NATIVE_NAMES[locale]}`}
        aria-expanded={!!at}
        aria-controls={at ? id : undefined}
        aria-busy={pending}
        className={cx(railButton(at ? "pressed" : "idle"), "text-[0.8125rem] font-bold tracking-[0.02em]", pending && "animate-pulse")}
      >
        {LOCALE_CODES[locale]}
      </button>
      {at
        ? createPortal(
            <div
              ref={panel}
              id={id}
              role="group"
              aria-label={t("language")}
              style={{ left: at.x, top: at.y }}
              className="animate-tip fixed z-[60] flex -translate-y-1/2 gap-1 rounded-[8px] bg-surface p-1.5 shadow-pop"
            >
              {LOCALES.map((l) => {
                const on = l === locale;
                return (
                  <button
                    key={l}
                    type="button"
                    lang={l}
                    aria-pressed={on}
                    onClick={() => choose(l)}
                    className={cx(
                      "flex h-11 items-center gap-2 rounded-[8px] pl-2 pr-4 text-[0.875rem] whitespace-nowrap transition-[background-color,color] duration-[var(--dur-quick)] ease-[var(--ease-out)] active:scale-[0.97]",
                      on ? "bg-accent-solid font-semibold text-on-accent shadow-ink" : "font-medium text-text-2 hover:bg-chip hover:text-text",
                    )}
                  >
                    <span aria-hidden className={cx("grid size-7 place-items-center rounded-full text-[0.6875rem] font-bold", on ? "bg-white/15" : "bg-tile")}>
                      {LOCALE_CODES[l]}
                    </span>
                    {LOCALE_NATIVE_NAMES[l]}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

const sideItem = "flex min-h-11 items-center gap-3 rounded-[8px] px-3 py-2 text-[0.90625rem] transition-colors duration-150";
const sideState = (on: boolean) => (on ? "bg-accent-soft font-semibold text-brand-ink" : "font-medium text-text-2 hover:bg-chip hover:text-text");

/**
 * The administrators' menu: every section with its name written out (icons alone have to be learnt).
 * With groups each line is a section, whose pages stand as tabs above the page; without, each line is a page.
 */
export function SideNav({ items, groups, label }: { items: NavItem[]; groups?: NavGroup[]; label: string }) {
  const pathname = usePathname();
  const gid = groups ? activeGroup(items, groups, pathname) : undefined;
  const lines = groups
    ? groups.flatMap((g) => {
        const first = items.find((i) => i.group === g.id);
        return first ? [{ key: g.id, href: first.href, label: g.label, icon: g.icon ?? first.icon, on: g.id === gid }] : [];
      })
    : items.map((i) => ({ key: i.href, href: i.href, label: i.label, icon: i.icon, on: isActive(i, pathname) }));
  return (
    <nav aria-label={label}>
      <ul className="space-y-1">
        {lines.map((l) => (
          <li key={l.key}>
            <Link href={l.href} aria-current={l.on ? "page" : undefined} className={cx(sideItem, sideState(l.on))}>
              <Icon name={l.icon} className="size-5 shrink-0" />
              <span className="min-w-0 break-words">{l.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** A quiet labelled link at the foot of the administrators' menu. */
export function SideLink({ href, label, icon }: { href: string; label: string; icon: keyof typeof RAIL_ICONS }) {
  const I = RAIL_ICONS[icon];
  const on = usePathname() === href.split("?")[0];
  return (
    <Link href={href} aria-current={on ? "page" : undefined} className={cx("flex min-h-10 items-center gap-3 rounded-[8px] px-3 py-1.5 text-[0.84375rem] transition-colors duration-150", sideState(on))}>
      <I aria-hidden className="size-[18px] shrink-0" strokeWidth={1.75} />
      <span className="min-w-0 break-words">{label}</span>
    </Link>
  );
}
