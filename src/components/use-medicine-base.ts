"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { MedicineOption } from "@/lib/medicines";

const kept = new Map<string, { items: MedicineOption[]; at: number }>();

/**
 * The clinic's whole medicine base, read once and searched in the browser: answers come at once on a slow
 * line, and what the doctor types on a patient's sheet never goes into an address. `load` on first use;
 * null until it is there (offline: the fields stay plain text).
 */
export function useMedicineBase(slug: string, { now = false }: { now?: boolean } = {}) {
  const [items, setItems] = useState<MedicineOption[] | null>(null);
  const busy = useRef(false);
  const load = useCallback(
    async (fresh = false) => {
      const have = kept.get(slug);
      if (have) setItems(have.items);
      if (busy.current || (have && !fresh && Date.now() - have.at < 60_000)) return;
      busy.current = true;
      try {
        const r = await fetch(`/c/${encodeURIComponent(slug)}/medicines/search?all=1`, { headers: { Accept: "application/json" }, cache: "no-store" });
        if (!r.ok) return;
        const data = (await r.json()) as { items: MedicineOption[] };
        kept.set(slug, { items: data.items, at: Date.now() });
        setItems(data.items);
      } catch {
        /* offline or signed out */
      } finally {
        busy.current = false;
      }
    },
    [slug],
  );
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the base once when the form opens
    if (now) void load(true);
  }, [now, load]);
  return { items, load };
}
