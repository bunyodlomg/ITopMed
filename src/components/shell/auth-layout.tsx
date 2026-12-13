import type { ReactNode } from "react";
import { currentTheme } from "./app-shell";
import { InstallApp } from "../install-app";
import { ForgetTypedForms } from "../forget-typed-forms";
import { BrandLogo } from "../brand";
import { Preferences } from "./preferences";

/** Centered card layout for sign-in and invitation pages. */
export async function AuthLayout({ eyebrow, title, subtitle, children, hideInstall }: { eyebrow?: string; title: string; subtitle?: ReactNode; children: ReactNode; /** The /install page has its own, larger button. */ hideInstall?: boolean }) {
  const theme = await currentTheme();
  return (
    <div className="relative flex min-h-dvh flex-col bg-bg">
      <header className="relative mx-auto flex w-full max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:flex-nowrap sm:gap-4 sm:px-6">
        <BrandLogo alt="Farhod MedServis" className="h-11 sm:h-14" />
        <div className="w-full min-w-0 sm:w-[300px]">
          <Preferences theme={theme} compact />
        </div>
      </header>
      <main id="main" className="relative flex flex-1 items-start justify-center px-4 pb-16 pt-6 sm:items-center sm:pt-0">
        <div className="animate-rise w-full max-w-[420px]">
          <div className="mb-7 text-center">
            {eyebrow ? <p className="mb-2 text-[0.8125rem] font-medium text-text-3">{eyebrow}</p> : null}
            <h1 className="text-balance text-[1.875rem] font-extrabold tracking-[-0.03em]">{title}</h1>
            {subtitle ? <p className="mt-2 text-pretty text-[0.9375rem] leading-relaxed text-text-2">{subtitle}</p> : null}
          </div>
          <div className="rounded-[28px] bg-surface p-6 shadow-card sm:p-8">{children}</div>
          {hideInstall ? null : (
            <div className="mx-auto mt-5 max-w-[300px]">
              <InstallApp />
              <ForgetTypedForms />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
