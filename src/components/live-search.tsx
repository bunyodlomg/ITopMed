"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useTransition } from "react";
import { cx } from "./ui/primitives";

/**
 * The search box of a GET search form that answers while you type (after a short
 * pause), like Spotlight: no need to press "Search". The form still works on
 * Enter and without JavaScript.
 */
export function LiveSearchInput({ name, defaultValue, placeholder, label, className, autoFocus }: { name: string; defaultValue: string; placeholder: string; label: string; className?: string; autoFocus?: boolean }) {
  const router = useRouter();
  const ref = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);

  const run = () => {
    const input = ref.current;
    const form = input?.form;
    if (!input || !form) return;
    const value = input.value.trim();
    if (value.length === 1) return; // one letter finds everyone
    const sp = new URLSearchParams();
    for (const [k, v] of new FormData(form)) if (typeof v === "string" && v) sp.set(k, v);
    if (!value) sp.delete(name);
    const action = form.getAttribute("action") || window.location.pathname;
    start(() => router.replace(sp.size ? `${action}?${sp.toString()}` : action, { scroll: false }));
  };

  return (
    <label className="relative block flex-1">
      <span className="sr-only">{label}</span>
      <Search aria-hidden className={cx("pointer-events-none absolute left-3.5 top-1/2 size-[18px] -translate-y-1/2", pending ? "animate-pulse text-accent" : "text-text-3")} />
      <input
        ref={ref}
        name={name}
        type="search"
        defaultValue={defaultValue}
        placeholder={placeholder}
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        aria-busy={pending}
        onChange={() => {
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(run, 320);
        }}
        className={cx("h-11 w-full rounded-[var(--radius-control)] border border-border-strong bg-surface pl-10 pr-3.5 text-[0.9375rem] focus:border-brand-ink focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]", className)}
      />
    </label>
  );
}
