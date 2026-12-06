"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";

/**
 * Which parts of the visit page a doctor works with — chosen by the doctor on
 * the page's own toolbar and remembered for that doctor on this device. The
 * page opens as the doctor's own empty paper (diagnosis lines, the recommendations, the next
 * visit); the complaints, history and examination lines are off until the doctor turns them on
 * from the toolbar's "Parts" menu. Medicines, tests and studies live in the tool rail beside it. Turning a part off never deletes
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
  studies: false,
  rxQuick: false,
  rxAssist: false,
  rxManual: false,
  lab: false,
  papers: false,
};

const EVENT = "itm-sheet-layout";
const keyOf = (owner: string) => `itm-sheet-layout3:${owner}`;

/** The layout as stored now (for code that runs once, outside React's render). */
export function readLayout(owner: string): SheetLayout {
  try {
    return parseLayout(localStorage.getItem(keyOf(owner)));
  } catch {
    return DEFAULT_LAYOUT;
  }
}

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
const ZOOM_EVENT = "itm-sheet-zoom";
const ZOOM_KEY = "itm-sheet-zoom";
export const ZOOM_STEPS = [80, 90, 100, 110, 125, 150, 175] as const;
function subscribeZoom(cb: () => void) {
  window.addEventListener(ZOOM_EVENT, cb);
  return () => window.removeEventListener(ZOOM_EVENT, cb);
}
/** The size of the writing on the page (per device), in per cent. */
export function useSheetZoom(): [number, (z: number) => void] {
  const z = useSyncExternalStore(
    subscribeZoom,
    () => {
      try {
        const n = Number(localStorage.getItem(ZOOM_KEY));
        return (ZOOM_STEPS as readonly number[]).includes(n) ? n : 100;
      } catch {
        return 100;
      }
    },
    () => 100,
  );
  const set = useCallback((n: number) => {
    try {
      localStorage.setItem(ZOOM_KEY, String(n));
    } catch {
      /* ignore */
    }
    window.dispatchEvent(new Event(ZOOM_EVENT));
  }, []);
  return [z, set];
}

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
