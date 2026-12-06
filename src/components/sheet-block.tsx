"use client";

import type { ReactNode } from "react";
import { useSheetLayout, type SheetBlock as Block } from "@/lib/sheet-layout";

/** A part of the visit page outside the sheet form, shown only when the doctor keeps it on. */
export function SheetBlock({ owner, block, children }: { owner: string; block: Block; children: ReactNode }) {
  const [layout] = useSheetLayout(owner);
  return layout[block] ? <>{children}</> : null;
}
