"use client";

import { useFormResult } from "@/components/ui/form";

/**
 * "This is a different person" — shown only after the server found a patient
 * with the same name and birth year, so the desk is not slowed down by it on
 * every new patient.
 */
export function DuplicateConfirm({ label }: { label: string }) {
  const result = useFormResult();
  if (result.message !== "clinic.desk.duplicateFound") return null;
  return (
    <label className="flex items-start gap-2 rounded-[var(--radius-control)] border border-warning bg-warning-soft px-3 py-2 text-[0.875rem] font-medium">
      <input type="checkbox" name="confirmNotDuplicate" className="mt-0.5 size-5 shrink-0 accent-[var(--accent)]" />
      <span>{label}</span>
    </label>
  );
}
