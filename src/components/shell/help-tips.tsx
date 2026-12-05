"use client";

import { CircleHelp } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { cx } from "../ui/primitives";

const KEY = "itm-help";
const EVENT = "itm-help-changed";

function readOn(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Help mode: a "?" button in the top bar. When it is on, pointing at (or
 * tabbing to) a part of the screen that has a `data-help` text shows that
 * explanation beside it — the sections of the menu, the visit sheet's buttons,
 * the queue's buttons. Off by default; the choice is remembered in this browser.
 */
export function HelpToggle({ compact }: { compact?: boolean }) {
  const t = useTranslations("help");
  const [on, setOn] = useState(false);
  useEffect(() => {
    const sync = () => setOn(readOn());
    sync();
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);
  const toggle = () => {
    try {
      localStorage.setItem(KEY, on ? "0" : "1");
    } catch {
      /* storage unavailable: help stays off */
    }
    window.dispatchEvent(new Event(EVENT));
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={on}
      aria-label={t("toggle")}
      title={`${t("toggle")} — ${on ? t("on") : t("off")}`}
      className={cx(
        "grid shrink-0 place-items-center rounded-full transition-colors",
        compact ? "size-11" : "size-14 shadow-control hover:shadow-raise",
        on ? "bg-accent-solid text-on-accent" : "bg-surface text-text-2 hover:text-text",
      )}
    >
      <CircleHelp aria-hidden className="size-5" />
    </button>
  );
}

/** The explanation bubble itself (mounted once in the app shell). */
export function HelpTips({ byHref = {} }: { byHref?: Record<string, string> }) {
  const [on, setOn] = useState(false);
  const [tip, setTip] = useState<{ text: string; x: number; y: number; below: boolean } | null>(null);
  const current = useRef<Element | null>(null);

  useEffect(() => {
    const sync = () => {
      setOn(readOn());
      setTip(null);
    };
    sync();
    window.addEventListener(EVENT, sync);
    return () => window.removeEventListener(EVENT, sync);
  }, []);

  useEffect(() => {
    if (!on) return;
    const show = (target: EventTarget | null) => {
      // An element's own text, else a menu link's (every place the menu is drawn: top bar, rail, phone menu, search).
      const own = target instanceof Element ? target.closest("[data-help]") : null;
      const link = !own && target instanceof Element ? target.closest("a[href]") : null;
      const el = own ?? link;
      if (el === current.current) return;
      current.current = el;
      const text = own ? own.getAttribute("data-help") : link ? byHref[new URL((link as HTMLAnchorElement).href).pathname] : null;
      if (!el || !text) return setTip(null);
      // The control under the pointer (a wrapper with display: contents has no box of its own).
      const box = (target instanceof Element ? target.closest("a,button,summary,label,input,select,textarea,[role=button]") : null) ?? el;
      const r = box.getBoundingClientRect();
      const below = r.top < 140;
      setTip({ text, x: Math.min(Math.max(r.left + r.width / 2, 170), window.innerWidth - 170), y: below ? r.bottom + 10 : r.top - 10, below });
    };
    const over = (e: PointerEvent) => show(e.target);
    const focus = (e: FocusEvent) => show(e.target);
    const hide = () => {
      current.current = null;
      setTip(null);
    };
    document.addEventListener("pointerover", over);
    document.addEventListener("focusin", focus);
    window.addEventListener("scroll", hide, { passive: true, capture: true });
    return () => {
      document.removeEventListener("pointerover", over);
      document.removeEventListener("focusin", focus);
      window.removeEventListener("scroll", hide, { capture: true });
    };
  }, [on, byHref]);

  if (!on || !tip) return null;
  return (
    <div
      role="tooltip"
      style={{ left: tip.x, top: tip.y }}
      className={cx(
        "pointer-events-none fixed z-[60] w-max max-w-[min(20rem,calc(100vw-2rem))] -translate-x-1/2 rounded-[12px] bg-text px-3.5 py-2.5 text-[0.84375rem] font-medium leading-snug text-surface shadow-pop print:hidden",
        tip.below ? "" : "-translate-y-full",
      )}
    >
      {tip.text}
    </div>
  );
}
