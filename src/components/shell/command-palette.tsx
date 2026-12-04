"use client";

import { ArrowRight, CornerDownLeft, FileText, Search, UserRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { cx } from "../ui/primitives";
import { Icon, type IconName } from "./icon";

export interface PaletteLink {
  href: string;
  label: string;
  icon?: IconName;
  /** Section heading shown above the page (e.g. "Moliya"). */
  group?: string;
}

export interface PaletteProps {
  pages: PaletteLink[];
  /** Quick actions shown first ("New patient"…). */
  actions?: PaletteLink[];
  /** POST endpoint returning { items: [{ id, mrn, name, birth, sex }] }; omit when the user may not read patients. */
  patientSearchUrl?: string;
  /** Where a found patient opens: `${patientHref}/${id}`. */
  patientHref?: string;
}

type Item =
  | { kind: "link"; key: string; href: string; label: string; hint?: string; icon?: IconName; section: "recent" | "actions" | "pages" }
  | { kind: "patient"; key: string; href: string; label: string; hint: string; section: "patients" };

/** Matches every word of the query anywhere in the label, ignoring case and Uzbek apostrophes. */
const RECENT_KEY = "itm-palette-recent";
/** Screens opened from the palette, newest first (addresses of screens only — never patients). */
function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 4) : [];
  } catch {
    return [];
  }
}
function rememberRecent(href: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([href, ...readRecent().filter((h) => h !== href)].slice(0, 4)));
  } catch {
    /* private mode or storage off: no recents */
  }
}

export function matches(label: string, query: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[ʻʼ'‘’`]/g, "");
  const hay = norm(label);
  return norm(query)
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

const noSubscribe = () => () => undefined;

/** The trigger in the top bar: looks like a search field, opens the palette. */
export function PaletteTrigger({ compact }: { compact?: boolean }) {
  const t = useTranslations("palette");
  const mac = useSyncExternalStore(
    noSubscribe,
    () => /Mac|iPhone|iPad/.test(navigator.platform),
    () => false,
  );
  const open = () => window.dispatchEvent(new Event("itm:palette"));
  if (compact) {
    return (
      <button
        type="button"
        onClick={(e) => {
          // Beside the phone menu button: never toggles the menu.
          e.preventDefault();
          e.stopPropagation();
          open();
        }}
        aria-label={t("open")} className="grid size-11 shrink-0 place-items-center rounded-full bg-surface text-text-2 shadow-control hover:text-text">
        <Search aria-hidden className="size-5" />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={open}
      aria-keyshortcuts={mac ? "Meta+K" : "Control+K"}
      className="flex h-14 min-w-14 shrink items-center gap-2.5 overflow-hidden rounded-full bg-surface pl-4 pr-2 text-[0.875rem] text-text-3 shadow-control transition-shadow hover:shadow-raise xl:w-[210px] 2xl:w-[280px]"
    >
      <Search aria-hidden className="size-[18px] shrink-0" />
      <span className="hidden min-w-0 flex-1 truncate text-left xl:block">{t("placeholderShort")}</span>
      <span className="sr-only xl:hidden">{t("open")}</span>
      <kbd className="hidden shrink-0 rounded-full bg-tile px-2.5 py-1 font-sans text-[0.75rem] font-semibold text-text-2 xl:block">{mac ? "⌘K" : "Ctrl K"}</kbd>
    </button>
  );
}

/**
 * Quick search (Ctrl/⌘ + K, or "/" outside a field): one box to find a patient
 * by name, card number, phone or birth year, open any screen or start a common
 * action — like Spotlight. Keyboard first: ↑ ↓ to choose, Enter to open, Esc to close.
 */
export function CommandPalette({ pages, actions = [], patientSearchUrl, patientHref }: PaletteProps) {
  const t = useTranslations("palette");
  const router = useRouter();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [patients, setPatients] = useState<{ id: string; mrn: string; name: string; birth: string }[]>([]);
  const [searching, setSearching] = useState(false);
  const [recent, setRecent] = useState<string[]>([]);

  const show = useCallback(() => {
    const d = dialog.current;
    if (!d || d.open) return;
    setQ("");
    setPatients([]);
    setActive(0);
    setRecent(readRecent());
    d.showModal();
    requestAnimationFrame(() => input.current?.focus());
  }, []);
  const hide = useCallback(() => dialog.current?.close(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (dialog.current?.open) hide();
        else show();
      } else if (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        show();
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("itm:palette", show);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("itm:palette", show);
    };
  }, [show, hide]);

  // Patients: searched on the server after a short pause; the last answer wins.
  const term = q.trim();
  const wantPatients = Boolean(patientSearchUrl) && term.length >= 2;
  useEffect(() => {
    if (!wantPatients || !patientSearchUrl) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const r = await fetch(patientSearchUrl, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify({ q: term }), cache: "no-store", signal: ctrl.signal });
        if (r.ok) {
          setPatients(((await r.json()) as { items: typeof patients }).items);
          setActive(0);
        }
      } catch {
        /* aborted or offline: keep what is shown */
      } finally {
        if (!ctrl.signal.aborted) setSearching(false);
      }
    }, 180);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
  }, [term, wantPatients, patientSearchUrl]);
  const busy = wantPatients && searching;

  const items = useMemo<Item[]>(() => {
    const query = q.trim();
    const acts = actions.filter((a) => !query || matches(a.label, query)).map<Item>((a) => ({ kind: "link", key: `a:${a.href}`, href: a.href, label: a.label, icon: a.icon, section: "actions" }));
    const pts = (wantPatients ? patients : []).map<Item>((p) => ({ kind: "patient", key: `p:${p.id}`, href: `${patientHref}/${p.id}`, label: p.name, hint: `${p.mrn} · ${p.birth}`, section: "patients" }));
    const pgs = pages
      .filter((p) => !query || matches(p.label, query) || (p.group ? matches(`${p.group} ${p.label}`, query) : false))
      .slice(0, query ? 8 : 12)
      .map<Item>((p) => ({ kind: "link", key: `g:${p.href}`, href: p.href, label: p.label, hint: p.group, icon: p.icon, section: "pages" }));
    // Empty box: the screens opened last come first (like Spotlight's recents).
    const rec = query
      ? []
      : recent.flatMap((href) => {
          const p = pages.find((x) => x.href === href);
          return p ? [{ kind: "link" as const, key: `r:${p.href}`, href: p.href, label: p.label, hint: p.group, icon: p.icon, section: "recent" as const }] : [];
        });
    const seen = new Set(rec.map((r) => r.href));
    return [...rec, ...pts, ...acts, ...pgs.filter((p) => !seen.has(p.href))];
  }, [q, actions, pages, patients, wantPatients, patientHref, recent]);

  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const go = (item: Item | undefined) => {
    if (!item) return;
    if (item.kind === "link" && item.section !== "actions") rememberRecent(item.href);
    hide();
    router.push(item.href);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (items.length ? (i + 1) % items.length : 0));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      go(items[active]);
    }
  };

  const sectionTitle = { recent: t("recent"), patients: t("patients"), actions: t("actions"), pages: t("pages") } as const;
  const shownQuery = q.trim();

  return (
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-title`}
      onClick={(e) => e.target === dialog.current && hide()}
      className="palette m-0 mx-auto mt-[min(12vh,120px)] max-h-[min(640px,calc(100dvh-2rem))] w-[min(680px,calc(100vw-1.5rem))] max-w-none overflow-hidden rounded-[28px] border border-border bg-surface p-0 text-text shadow-pop backdrop:bg-[rgb(10_11_13/0.45)]"
    >
      <h2 id={`${id}-title`} className="sr-only">
        {t("title")}
      </h2>
      <div className="flex items-center gap-3 border-b border-border px-5">
        <Search aria-hidden className={cx("size-5 shrink-0", busy ? "animate-pulse text-accent" : "text-text-3")} />
        <input
          ref={input}
          role="combobox"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={items[active] ? `${id}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          value={q}
          onChange={(e) => {
            setQ(e.target.value.slice(0, 100));
            setActive(0);
          }}
          onKeyDown={onKeyDown}
          placeholder={patientSearchUrl ? t("placeholder") : t("placeholderPages")}
          className="h-16 min-w-0 flex-1 border-0 bg-transparent text-[1.0625rem] shadow-none outline-none ring-0 placeholder:text-text-3 focus:outline-none focus-visible:outline-none!"
        />
        <kbd className="hidden shrink-0 rounded-full bg-tile px-2.5 py-1 font-sans text-[0.75rem] font-semibold text-text-2 sm:block">Esc</kbd>
      </div>

      <ul ref={list} id={`${id}-list`} role="listbox" aria-label={t("title")} className="max-h-[min(460px,calc(100dvh-12rem))] overflow-y-auto overscroll-contain p-2">
        {items.length === 0 ? (
          <li role="presentation" className="px-4 py-10 text-center text-[0.875rem] text-text-3">
            {busy ? t("searching") : shownQuery.length >= 2 ? t("nothing", { q: shownQuery }) : t("startTyping")}
          </li>
        ) : null}
        {items.map((item, i) => {
          const head = i === 0 || items[i - 1]!.section !== item.section;
          const on = i === active;
          return (
            <li key={item.key} role="presentation">
              {head ? <p className="px-3 pb-1.5 pt-3 text-[0.71875rem] font-semibold uppercase tracking-[0.05em] text-text-3">{sectionTitle[item.section]}</p> : null}
              <div
                id={`${id}-${i}`}
                role="option"
                aria-selected={on}
                data-index={i}
                onMouseMove={() => active !== i && setActive(i)}
                onClick={() => go(item)}
                className={cx("flex min-h-12 cursor-pointer items-center gap-3 rounded-[14px] px-3 py-2", on ? "bg-chip" : "")}
              >
                <span aria-hidden className={cx("grid size-9 shrink-0 place-items-center rounded-full", on ? "bg-accent-solid text-on-accent" : "bg-tile text-text-2")}>
                  {item.kind === "patient" ? <UserRound className="size-[18px]" /> : item.icon ? <Icon name={item.icon} className="size-[18px]" /> : <FileText className="size-[18px]" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[0.9375rem] font-medium">{item.label}</span>
                  {item.hint ? <span className="block truncate text-[0.78125rem] text-text-3 tabular-nums">{item.hint}</span> : null}
                </span>
                {on ? <ArrowRight aria-hidden className="size-4 shrink-0 text-text-2" /> : null}
              </div>
            </li>
          );
        })}
      </ul>

      <div aria-hidden className="hidden items-center gap-4 border-t border-border bg-surface-2 px-5 py-2.5 text-[0.75rem] text-text-3 sm:flex">
        <span className="flex items-center gap-1.5">
          <kbd className="rounded-[6px] bg-tile px-1.5 font-sans font-semibold text-text-2">↑</kbd>
          <kbd className="rounded-[6px] bg-tile px-1.5 font-sans font-semibold text-text-2">↓</kbd>
          {t("keyChoose")}
        </span>
        <span className="flex items-center gap-1.5">
          <kbd className="grid h-[18px] place-items-center rounded-[6px] bg-tile px-1 text-text-2">
            <CornerDownLeft className="size-3" />
          </kbd>
          {t("keyOpen")}
        </span>
        <span className="ml-auto">{t("keySlash")}</span>
      </div>
    </dialog>
  );
}
