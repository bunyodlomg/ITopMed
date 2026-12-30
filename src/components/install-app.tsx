"use client";

import { CheckCircle2, ChevronRight, Download, Share } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { buttonClass } from "./ui/primitives";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

/**
 * The browser's install offer arrives once, often before React mounts: keep it
 * at module level so every InstallApp on the page (and after client-side
 * navigation) can use it.
 */
let deferred: BeforeInstallPromptEvent | null = null;
const waiters = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    waiters.forEach((w) => w());
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    waiters.forEach((w) => w());
  });
}

function isStandalone() {
  return window.matchMedia("(display-mode: standalone)").matches || window.matchMedia("(display-mode: window-controls-overlay)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
}

function isIos() {
  const ua = navigator.userAgent;
  return /iPad|iPhone|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
}

/**
 * "Install app" for every platform:
 *  - Chromium (Android, Windows, macOS, Linux, ChromeOS): the native install prompt.
 *  - iOS/iPadOS Safari (no prompt API): a short Share → "Add to Home Screen" hint.
 *  - Anything else: a link to /install with step-by-step instructions.
 * Hidden when already running as an installed app.
 * `variant="page"` is the large button on /install itself, `"row"` the two-line row under the sign-in form.
 */
export function InstallApp({ compact, variant = "inline" }: { compact?: boolean; variant?: "inline" | "page" | "row" }) {
  const t = useTranslations("pwa");
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [ios, setIos] = useState(false);
  const [installed, setInstalled] = useState<boolean | null>(null);

  useEffect(() => {
    const sync = () => {
      setPrompt(deferred);
      if (!deferred && isStandalone()) setInstalled(true);
    };
    // Platform detection runs after hydration on purpose (client-only facts).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setInstalled(isStandalone());
    setIos(isIos());
    sync();
    waiters.add(sync);
    const onInstalled = () => setInstalled(true);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      waiters.delete(sync);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const page = variant === "page";
  if (installed === null) return page ? <div aria-hidden className="h-12" /> : null;
  if (installed) {
    return page ? (
      <p className="flex items-center justify-center gap-2 rounded-[10px] bg-success-soft px-4 py-3 text-[0.875rem] font-semibold text-success">
        <CheckCircle2 aria-hidden className="size-5" />
        {t("installed")}
      </p>
    ) : null;
  }

  const row = "flex w-full items-center gap-3 rounded-[10px] border border-border bg-surface-2 p-3 text-left transition-colors hover:border-border-strong";
  const rowBody = (
    <>
      <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-[6px] bg-sunken text-text-2">
        <Download className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[0.875rem] font-medium text-text">{t("install")}</span>
        <span className="block text-[0.78125rem] text-text-2">{t("installHint")}</span>
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-text-3" />
    </>
  );

  if (prompt) {
    return (
      <button
        type="button"
        onClick={async () => {
          await prompt.prompt();
          const choice = await prompt.userChoice;
          if (choice.outcome === "accepted") setInstalled(true);
          deferred = null;
          setPrompt(null);
        }}
        className={
          page
            ? buttonClass("primary", "md", "h-12 w-full text-[0.9375rem]")
            : variant === "row"
            ? row
            : "flex h-9 w-full items-center justify-center gap-2 rounded-[var(--radius-control)] bg-accent-soft px-3 text-[0.8125rem] font-semibold text-accent-hover hover:opacity-90"
        }
      >
        {variant === "row" ? (
          rowBody
        ) : (
          <>
            <Download aria-hidden className="size-4" />
            {t("install")}
          </>
        )}
      </button>
    );
  }

  if (ios) {
    return (
      <p className={compact ? "hidden" : "flex items-start gap-2 rounded-[8px] bg-accent-soft px-3 py-2 text-[0.78125rem] leading-snug text-accent-hover"}>
        <Share aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t("iosHint")}
      </p>
    );
  }

  // No install prompt here (Firefox, Safari on a Mac, or the browser hasn't offered it yet).
  if (page) return <p className="rounded-[10px] bg-surface-2 px-4 py-3 text-center text-[0.84375rem] leading-relaxed text-text-2">{t("useMenu")}</p>;
  if (compact) return null;
  if (variant === "row") {
    return (
      <Link href="/install" className={row}>
        {rowBody}
      </Link>
    );
  }
  return (
    <Link href="/install" className="flex h-9 w-full items-center justify-center gap-2 rounded-[var(--radius-control)] bg-accent-soft px-3 text-[0.8125rem] font-semibold text-accent-hover hover:opacity-90">
      <Download aria-hidden className="size-4" />
      {t("install")}
    </Link>
  );
}
