"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/** Even with no change seen, the screen reloads its data this often (times and "≈ 11:05" estimates move on). */
const FULL_EVERY_MS = 60_000;

/**
 * Keeps a live screen current without weighing on the server: every few
 * seconds it asks /c/<slug>/changes for a tiny fingerprint of the clinic's
 * recent activity and reloads the page data only when that moves (or once a
 * minute anyway, and at once when the person comes back to the tab) - never
 * while someone is typing in a field, a fold is open, or the tab is hidden.
 */
export function AutoRefresh({ seconds = 20 }: { seconds?: number }) {
  const router = useRouter();
  const slug = useParams<{ slug?: string }>()?.slug;
  // The fingerprint the data on screen belongs to.
  const last = useRef<string | null>(null);
  const mounted = useRef(false);

  // Rendered again = fresh data from the server (after a form on this page was sent, or a
  // refresh): take the fingerprint as of now, so the next tick does not reload it all again.
  useEffect(() => {
    if (!mounted.current || !slug) return;
    let alive = true;
    fetch(`/c/${slug}/changes`, { cache: "no-store", credentials: "same-origin" })
      .then((r) => (r.ok ? (r.json() as Promise<{ v?: string }>) : null))
      .then((j) => {
        if (alive && j?.v) last.current = j.v;
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  });

  useEffect(() => {
    mounted.current = true;
    let fullAt = Date.now();
    let busy = false;
    const idle = () => {
      if (document.hidden) return false;
      // Showing the copy saved on this device: a refresh would only reload that copy. (navigator.onLine is not
      // asked: on a clinic network without internet it says "offline" while the clinic's server answers.)
      if (document.querySelector('meta[name="itm-cached-at"]')) return false;
      const el = document.activeElement;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || (el as HTMLElement).isContentEditable)) return false;
      return !document.querySelector("details[open]");
    };
    const reload = () => {
      fullAt = Date.now();
      router.refresh();
    };
    const check = async (force = false) => {
      if (busy || !idle()) return;
      if (!slug) return reload();
      busy = true;
      try {
        // Asked first even when a full reload is due: no answer = the screen stays as it is.
        const res = await fetch(`/c/${slug}/changes`, { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(15_000) });
        if (res.redirected) return reload(); // signed out meanwhile: the reload leads to sign-in
        const v = res.ok ? ((await res.json()) as { v?: string }).v ?? null : null;
        if (force || Date.now() - fullAt >= FULL_EVERY_MS || (v && last.current !== null && v !== last.current)) reload();
        if (v) last.current = v;
      } catch {
        // Network hiccup: the next tick asks again.
      } finally {
        busy = false;
      }
    };
    void check(); // first fingerprint
    const id = window.setInterval(() => void check(), seconds * 1000);
    // Back to the tab (or to the window, e.g. after printing a ticket): reload only if something
    // changed meanwhile - the fingerprint says so - not unconditionally.
    const back = () => {
      if (!document.hidden) void check();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      mounted.current = false;
      window.clearInterval(id);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [router, seconds, slug]);
  return null;
}
