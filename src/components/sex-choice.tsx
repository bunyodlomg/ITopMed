"use client";

import { useFormResult } from "@/components/ui/form";

/** Two large buttons (women / men) instead of a drop-down: one tap, and it survives a server answer. */
export function SexChoice({ legend, labels }: { legend: string; labels: { FEMALE: string; MALE: string } }) {
  const result = useFormResult();
  const kept = result.values?.sex;
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-[0.875rem] font-medium">{legend}</legend>
      <div className="grid grid-cols-2 gap-2">
        {(["FEMALE", "MALE"] as const).map((sx) => (
          <label
            key={`${sx}-${result.nonce ?? 0}`}
            className="flex h-12 cursor-pointer items-center justify-center rounded-[var(--radius-control)] border border-border-strong bg-surface-2 text-[0.9375rem] font-semibold has-[:checked]:border-accent has-[:checked]:bg-accent-solid has-[:checked]:text-on-accent has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-[var(--focus)]"
          >
            <input type="radio" name="sex" value={sx} required defaultChecked={kept === sx} className="sr-only" />
            {labels[sx]}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
