"use client";

import { ArrowLeft } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect } from "react";
import { cx } from "../ui/primitives";

const TRAIL = "itm-trail";
/** An id in an address (a visit, a patient, a paper): the page up to it is the one to return to. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readTrail(): string[] {
  try {
    const v = JSON.parse(sessionStorage.getItem(TRAIL) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
function writeTrail(trail: string[]) {
  try {
    sessionStorage.setItem(TRAIL, JSON.stringify(trail.slice(-50)));
  } catch {
    /* private mode: back falls back to the page above */
  }
}

/** The page above this one when there is no screen of ours to return to (a paper opened in a new tab). */
export function pageAbove(path: string, menu: string[], home: string): string {
  const parts = path.split("/").filter(Boolean);
  for (let i = parts.length - 2; i >= 0; i--) if (ID.test(parts[i]!)) return "/" + parts.slice(0, i + 1).join("/");
  const above = menu.filter((h) => h !== path && path.startsWith(h + "/")).sort((a, b) => b.length - a.length)[0];
  return above ?? home;
}

/** Something on the screen that Escape should close first: a menu, a list, a dialog. */
function popupOpen(): boolean {
  const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
  if ([...document.querySelectorAll('dialog[open], [role="dialog"], [aria-modal="true"], [role="listbox"], [role="menu"]')].some(visible)) return true;
  if ([...document.querySelectorAll('[aria-expanded="true"]')].some(visible)) return true;
  return [...document.querySelectorAll("details[open]")].some((d) => {
    const pane = d.lastElementChild;
    if (!pane || pane.tagName === "SUMMARY") return false;
    const pos = getComputedStyle(pane).position;
    return pos === "absolute" || pos === "fixed";
  });
}

const typing = (el: Element | null) => !!el && (el.matches("input, textarea, select") || (el as HTMLElement).isContentEditable);

/**
 * "Back" on every screen, as a button in the top bar and the Escape key: one step back to the
 * screen the user came from (the browser's own history, so the page keeps its place), or, when
 * the screen was opened on its own (a paper in a new tab, a link), to the page above it.
 * Escape first closes what is open (a menu, a list, a dialog) and leaves a text field; only then
 * does it go back. What a doctor typed on the visit sheet is kept on the device, so going back loses nothing.
 */
export function BackNav({ home, menu, label, compact }: { home: string; menu: string[]; label: string; compact?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    if (compact) return; // one of the two buttons keeps the trail
    const trail = readTrail();
    if (trail.at(-1) !== pathname) {
      if (trail.at(-2) === pathname) trail.pop();
      else trail.push(pathname);
      writeTrail(trail);
    }
  }, [pathname, compact]);

  const back = useCallback(() => {
    const trail = readTrail();
    if (trail.length >= 2 && trail.at(-1) === pathname && window.history.length > 1) {
      writeTrail(trail.slice(0, -1));
      router.back();
    } else {
      const to = pageAbove(pathname, menu, home);
      writeTrail([to]);
      router.push(to);
    }
  }, [pathname, menu, home, router]);

  useEffect(() => {
    if (compact) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.repeat || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (popupOpen()) return; // that closes first
      const el = document.activeElement;
      if (typing(el)) {
        (el as HTMLElement).blur();
        return;
      }
      if (pathname === home) return;
      e.preventDefault();
      back();
    };
    // Capture: decide before the menus' own Escape handlers close themselves.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [back, pathname, home, compact]);

  if (pathname === home) return null;
  return (
    <button
      type="button"
      onClick={back}
      aria-label={label}
      title={`${label} (Esc)`}
      aria-keyshortcuts="Escape"
      className={cx(
        "grid shrink-0 place-items-center rounded-full bg-surface text-text-2 shadow-control transition-colors hover:text-text active:scale-95 print:hidden",
        compact ? "size-11" : "size-14",
      )}
    >
      <ArrowLeft aria-hidden className={compact ? "size-5" : "size-[1.375rem]"} />
    </button>
  );
}
