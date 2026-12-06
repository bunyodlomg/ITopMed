"use client";

import type { ReactNode } from "react";
import { useSheetLayout, type SheetBlock as Block } from "@/lib/sheet-layout";

/** A part of the visit page outside the sheet form, shown only when the doctor keeps it (or one of them) on, or `always`. */
export function SheetBlock({ owner, block, always, children }: { owner: string; block: Block | Block[]; always?: boolean; children: ReactNode }) {
  const [layout] = useSheetLayout(owner);
  const on = always || (Array.isArray(block) ? block : [block]).some((b) => layout[b]);
  return on ? <>{children}</> : null;
}
