"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

/** Back to the screen the person came from (the clinic's start page when there is none). */
export function BackButton({ className, children, home = "/" }: { className?: string; children: ReactNode; home?: string }) {
  const router = useRouter();
  return (
    <button type="button" className={className} onClick={() => (window.history.length > 1 ? router.back() : router.push(home))}>
      {children}
    </button>
  );
}
