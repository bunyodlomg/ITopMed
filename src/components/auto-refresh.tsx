"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Keeps a queue screen current: refreshes the server data every few seconds, and at once when
 * the person comes back to the window or tab (what the desk entered meanwhile is there right
 * away) - but never while someone is typing in a field, a fold is open, or the tab is hidden.
 */
export function AutoRefresh({ seconds = 20 }: { seconds?: number }) {
  const router = useRouter();
  useEffect(() => {
    const refresh = () => {
      if (document.hidden) return;
      // Offline (or showing the copy saved on this device): a refresh would only reload that copy.
      if (!navigator.onLine || document.querySelector('meta[name="itm-cached-at"]')) return;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el as HTMLElement).isContentEditable)) return;
      if (document.querySelector("details[open]")) return;
      router.refresh();
    };
    const id = window.setInterval(refresh, seconds * 1000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [router, seconds]);
  return null;
}
