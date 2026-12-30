"use client";

import NextLink from "next/link";
import { useState, type ComponentProps } from "react";

/**
 * The app's link: use it everywhere instead of next/link (ESLint says so). It prepares the next
 * screen only once the pointer, finger or focus is on it, not as soon as it is visible: a menu and
 * a list otherwise send 20-200 requests on every opening and again after every live refresh - each
 * a sign-in check on the server and all of them in the way of what the person asked for.
 * prefetch={false}: never (pages that open in a new tab).
 */
export function IntentLink({ onMouseEnter, onFocus, onTouchStart, prefetch, ...rest }: ComponentProps<typeof NextLink>) {
  const [intent, setIntent] = useState(false);
  return (
    <NextLink
      {...rest}
      prefetch={intent && prefetch !== false ? null : false}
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
