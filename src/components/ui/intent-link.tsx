"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";

/**
 * A Link for rows of long lists (patients, debtors): it prefetches only once the
 * pointer or focus is on it, not as soon as it scrolls into view. A list of 50
 * rows with two links each otherwise sends ~200 prefetch requests on every open
 * and every live refresh - each one a full sign-in check on the server.
 */
export function IntentLink({ onMouseEnter, onFocus, onTouchStart, ...rest }: Omit<ComponentProps<typeof Link>, "prefetch">) {
  const [intent, setIntent] = useState(false);
  return (
    <Link
      {...rest}
      prefetch={intent ? null : false}
      onMouseEnter={(e) => {
        setIntent(true);
        onMouseEnter?.(e);
      }}
      onFocus={(e) => {
        setIntent(true);
        onFocus?.(e);
      }}
      onTouchStart={(e) => {
        setIntent(true);
        onTouchStart?.(e);
      }}
    />
  );
}
