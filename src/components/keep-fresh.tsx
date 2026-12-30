"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** When this browser first showed each copy of a screen's data (by the server's stamp; no clocks are compared). */
const shownAt = new Map<string, number>();
/** The last form sent in this tab: anything shown before it may be out of date. */
let sentAt = 0;
if (typeof document !== "undefined") document.addEventListener("submit", () => void (sentAt = Date.now()), true);

/**
 * For list screens that Next.js keeps in memory (`unstable_dynamicStaleTime`): coming back to one shows it at
 * once, without waiting for the server. This component then brings the data up to date in the background when
 * the copy is older than `maxAge` seconds or a form was sent since. Never on screens where a record is edited:
 * there an old copy could be typed over newer data (tests/speed-rules.test.ts holds the list).
 */
export function KeepFreshClient({ stamp, maxAge }: { stamp: string; maxAge: number }) {
  const router = useRouter();
  useEffect(() => {
    const first = shownAt.get(stamp);
    if (first === undefined) {
      if (shownAt.size > 200) shownAt.clear();
      shownAt.set(stamp, Date.now());
      return;
    }
    // A copy saved on this device is on screen (no server): a refresh would only load that copy again.
    if (document.querySelector('meta[name="itm-cached-at"]')) return;
    if (Date.now() - first > maxAge * 1000 || sentAt > first) router.refresh();
  }, [stamp, maxAge, router]);
  return null;
}
