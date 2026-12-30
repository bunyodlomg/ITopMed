"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

/** Quick screens open before this: no flash of a bar. */
const SHOW_AFTER_MS = 120;
const GIVE_UP_MS = 30_000;

/** A thin line at the top from a click on any link until its screen is there, so a slow line never looks like a missed click. */
export function RouteProgress() {
  const here = `${usePathname()}?${useSearchParams()}`;
  const [from, setFrom] = useState<string | null>(null);

  useEffect(() => {
    let timers: ReturnType<typeof setTimeout>[] = [];
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download") || a.origin !== location.origin) return;
      if (a.pathname === location.pathname && a.search === location.search) return;
      timers.forEach(clearTimeout);
      timers = [setTimeout(() => setFrom(here), SHOW_AFTER_MS), setTimeout(() => setFrom(null), GIVE_UP_MS)];
    };
    document.addEventListener("click", onClick, true);
    return () => {
      timers.forEach(clearTimeout);
      document.removeEventListener("click", onClick, true);
    };
  }, [here]);

  return from === here ? <div aria-hidden className="route-progress print:hidden" /> : null;
}
