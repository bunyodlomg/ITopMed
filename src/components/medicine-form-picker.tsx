"use client";

import { MedicineFormIcon } from "./medicine-form-icon";
import { useFormResult } from "./ui/form";

/** The medicine's form as pills with a picture: one tap instead of a long list. */
export function MedicineFormPicker({ label, options, defaultValue }: { label: string; options: { value: string; label: string }[]; defaultValue: string }) {
  // React resets a form after its action: a returned value (a server error) remounts the pills with that choice.
  const chosen = useFormResult().values?.form ?? defaultValue;
  return (
    <fieldset key={chosen}>
      <legend className="text-[0.8125rem] font-medium">{label}</legend>
      <div className="mt-2 flex flex-wrap gap-2">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 cursor-pointer items-center gap-2 rounded-[8px] border border-border-strong bg-surface-2 px-3.5 text-[0.84375rem] font-medium text-text-2 transition-colors hover:text-text has-[:checked]:border-accent has-[:checked]:bg-accent-soft has-[:checked]:text-text has-[:focus-visible]:ring-4 has-[:focus-visible]:ring-[var(--focus)]"
          >
            <input type="radio" name="form" value={o.value} defaultChecked={o.value === chosen} className="sr-only" />
            <MedicineFormIcon form={o.value} className="size-[1.125rem] shrink-0" />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
