"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { pButtonClass, type PButtonVariant } from "./ui";

/** The patient app's submit button: full width, 56 px, the clinic's colour; spins while sending. */
export function PSubmit({ children, variant = "primary" }: { children: ReactNode; variant?: PButtonVariant }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} aria-busy={pending} className={pButtonClass(variant)}>
      {pending ? <span aria-hidden className="size-5 animate-spin rounded-full border-2 border-current border-r-transparent" /> : null}
      {children}
    </button>
  );
}
