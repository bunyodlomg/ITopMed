"use client";

import { ChevronDown, LogOut, Printer, ShieldCheck } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { useTranslations } from "next-intl";
import { useEffect, useRef } from "react";
import { InstallApp } from "../install-app";
import { Preferences } from "./preferences";

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "") + (parts[1]?.[0] ?? "")).toUpperCase() || "·";
}

/**
 * The person chip at the right of the top bar. A native <details>, so it opens
 * without JavaScript; with it, a click outside or Escape closes it.
 */
export function AccountMenu({ name, detail, place, signOut, securityHref, printersHref, theme, textSize }: { name: string; detail: string; /** The clinic the person is working in (the header itself shows only its logo). */ place?: string; signOut: () => Promise<void>; securityHref?: string; printersHref?: string; theme?: "light" | "dark" | "system"; textSize?: "normal" | "large" | "xl" }) {
  const t = useTranslations();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const el = ref.current;
      if (!el?.open) return;
      // Escape on an open list (language) closes that list only.
      if (e instanceof KeyboardEvent && e.target instanceof Element && CSS.supports("selector(:open)") && e.target.closest("select")?.matches(":open")) return;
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
    <details ref={ref} className="group/acc relative shrink-0">
      {/* The visible name is part of the accessible name (WCAG 2.5.3: "click Test Shifokor" works by voice). */}
      <summary
        className="flex h-11 cursor-pointer list-none items-center gap-2.5 rounded-[8px] px-1.5 transition-colors hover:bg-chip [&::-webkit-details-marker]:hidden"
      >
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-sunken text-[0.8125rem] font-semibold text-brand-ink">
          {initials(name)}
        </span>
        <span className="hidden min-w-0 max-w-[170px] leading-tight xl:block">
          <span className="block truncate text-[0.875rem] font-semibold">{name}</span>
          <span className="block truncate text-[0.75rem] text-text-3">{detail}</span>
        </span>
        <span className="sr-only">{t("a11y.accountMenu")}</span>
        <ChevronDown aria-hidden className="hidden size-4 text-text-3 transition-transform duration-[var(--dur-quick)] ease-[var(--ease-out)] group-open/acc:rotate-180 xl:block" />
      </summary>
      <div className="animate-drop absolute right-0 top-[calc(100%+8px)] z-40 w-[280px] space-y-3 rounded-[12px] bg-surface p-3 shadow-pop [transform-origin:top_right]">
        <div className="px-2 pt-1">
          <p className="truncate text-[0.9375rem] font-semibold">{name}</p>
          <p className="truncate text-[0.8125rem] text-text-3">{detail}</p>
          {place ? <p className="truncate text-[0.8125rem] text-text-2">{place}</p> : null}
        </div>
        {theme ? <Preferences theme={theme} textSize={textSize} /> : null}
        <InstallApp />
        <div className="space-y-1 border-t border-border pt-2">
          {printersHref ? (
            <Link href={printersHref} className="flex h-11 items-center gap-3 rounded-[8px] px-3 text-[0.875rem] font-medium text-text-2 hover:bg-chip hover:text-text">
              <Printer aria-hidden className="size-[18px]" />
              {t("printers.title")}
            </Link>
          ) : null}
          {securityHref ? (
            <Link href={securityHref} className="flex h-11 items-center gap-3 rounded-[8px] px-3 text-[0.875rem] font-medium text-text-2 hover:bg-chip hover:text-text">
              <ShieldCheck aria-hidden className="size-[18px]" />
              {t("common.accountSecurity")}
            </Link>
          ) : null}
          <form action={signOut}>
            <button type="submit" className="flex h-11 w-full items-center gap-3 rounded-[8px] px-3 text-[0.875rem] font-medium text-text-2 hover:bg-chip hover:text-text">
              <LogOut aria-hidden className="size-[18px]" />
              {t("common.signOut")}
            </button>
          </form>
        </div>
      </div>
    </details>
  );
}
