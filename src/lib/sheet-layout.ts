"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * Which parts of the visit page a doctor works with — chosen by the doctor on
 * the page's own toolbar and remembered for that doctor on this device. The
 * page opens as a clean sheet of paper: complaints, history and examination
 * are off until the doctor turns them on. Turning a part off never deletes
 * what is written in it (the text is still saved and printed).
 */
export const SHEET_BLOCKS = ["page", "complaints", "history", "examination", "dx", "next", "studies", "rxQuick", "rxAssist", "rxManual", "lab", "papers"] as const;
export type SheetBlock = (typeof SHEET_BLOCKS)[number];
export type SheetLayout = Record<SheetBlock, boolean>;

export const DEFAULT_LAYOUT: SheetLayout = {
  page: true,
  complaints: false,
  history: false,
  examination: false,
  dx: true,
  next: true,
  studies: true,
  rxQuick: true,
  rxAssist: true,
  rxManual: true,
  lab: true,
  papers: true,
};

const EVENT = "itm-sheet-layout";
const keyOf = (owner: string) => `itm-sheet-layout:${owner}`;

export function parseLayout(raw: string | null): SheetLayout {
  if (!raw) return DEFAULT_LAYOUT;
  try {
    const v = JSON.parse(raw) as Partial<Record<string, unknown>>;
    return Object.fromEntries(SHEET_BLOCKS.map((b) => [b, typeof v[b] === "boolean" ? v[b] : DEFAULT_LAYOUT[b]])) as SheetLayout;
  } catch {
    return DEFAULT_LAYOUT;
  }
}

function subscribe(cb: () => void) {
  window.addEventListener(EVENT, cb);
  window.addEventListener("storage", cb);
  return () => {
    window.removeEventListener(EVENT, cb);
    window.removeEventListener("storage", cb);
  };
}

/** The doctor's layout and a setter; every part of the page that uses it follows at once. */
export function useSheetLayout(owner: string): [SheetLayout, (b: SheetBlock, on: boolean) => void, () => void] {
  const raw = useSyncExternalStore(
    subscribe,
    () => {
      try {
        return localStorage.getItem(keyOf(owner));
      } catch {
        return null;
      }
    },
    () => null,
  );
  const layout = useMemo(() => parseLayout(raw), [raw]);
  const write = useCallback(
    (next: SheetLayout | null) => {
      try {
        if (next) localStorage.setItem(keyOf(owner), JSON.stringify(next));
        else localStorage.removeItem(keyOf(owner));
      } catch {
        /* storage unavailable: the default layout stays */
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [owner],
  );
  const set = useCallback((b: SheetBlock, on: boolean) => write({ ...layout, [b]: on }), [layout, write]);
  const reset = useCallback(() => write(null), [write]);
  return [layout, set, reset];
}
