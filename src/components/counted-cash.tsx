"use client";

import { useState } from "react";
import { formatMoneyText, parseMoney } from "@/lib/money";

/**
 * The counted-cash field of the shift close, with the difference shown while
 * typing (shortage in red, surplus in amber, "matches" in green) so the
 * cashier recounts before closing instead of after.
 */
export function CountedCash({ expectedMinor, currency, locale, labels }: { expectedMinor: string; currency: string; locale: string; labels: { field: string; hint: string; matches: string; shortage: string; surplus: string } }) {
  const [v, setV] = useState("");
  const counted = v.trim() ? parseMoney(v, currency) : null;
  const diff = counted === null ? null : counted - BigInt(expectedMinor);
  const fmt = (m: bigint) => formatMoneyText(m < 0n ? -m : m, currency, locale);
  return (
    <div className="space-y-1.5">
      <label htmlFor="counted" className="block text-[0.875rem] font-medium">{labels.field}</label>
      <input
        id="counted"
        name="counted"
        inputMode="decimal"
        required
        autoComplete="off"
        value={v}
        onChange={(e) => setV(e.target.value)}
        aria-describedby="counted-diff"
        className="h-12 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface px-4 text-[1.125rem] font-semibold tabular-nums"
      />
      <p id="counted-diff" aria-live="polite" className="min-h-6 text-[0.875rem]">
        {diff === null ? (
          <span className="text-text-3">{labels.hint}</span>
        ) : diff === 0n ? (
          <span className="font-semibold text-success">{labels.matches}</span>
        ) : diff < 0n ? (
          <span className="font-semibold text-danger">{labels.shortage}: {fmt(diff)}</span>
        ) : (
          <span className="font-semibold text-warning">{labels.surplus}: {fmt(diff)}</span>
        )}
      </p>
    </div>
  );
}
