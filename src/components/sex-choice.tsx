"use client";

import { useFormResult } from "@/components/ui/form";

/** Women / men as one segmented control instead of a drop-down: one tap, and it survives a server answer. */
export function SexChoice({ legend, labels }: { legend: string; labels: { FEMALE: string; MALE: string } }) {
  const result = useFormResult();
  const kept = result.values?.sex;
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-[0.8125rem] font-medium">{legend}</legend>
      <div className="grid h-11 grid-cols-2 gap-1 rounded-[var(--radius-control)] border border-border-strong bg-tile p-1 sm:h-10">
        {(["FEMALE", "MALE"] as const).map((sx) => (
          <label
            key={`${sx}-${result.nonce ?? 0}`}
            className="flex cursor-pointer items-center justify-center rounded-[6px] text-[0.875rem] font-medium text-text-2 transition-colors hover:text-text has-[:checked]:bg-surface has-[:checked]:font-semibold has-[:checked]:text-brand-ink has-[:checked]:shadow-raise has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-[var(--focus)]"
          >
            <input type="radio" name="sex" value={sx} required defaultChecked={kept === sx} className="sr-only" />
            {labels[sx]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
