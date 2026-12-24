import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { currentTheme } from "./app-shell";
import { InstallApp } from "../install-app";
import { ForgetTypedForms } from "../forget-typed-forms";
import { BrandMark, ClinicLogoMark } from "../brand";
import { Preferences } from "./preferences";

/**
 * Sign-in, first-run and device pages: the form on a plain white panel, and on a wide
 * screen a quiet navy canvas beside it. On the patients' pages (`staff={false}`) the
 * canvas shows the clinic's name (`eyebrow`) instead of the staff lines.
 */
export async function AuthLayout({ logo = null, eyebrow, title, subtitle, children, hideInstall, staff = true }: { /** The clinic's own logo, on that clinic's own pages only. */ logo?: string | null; eyebrow?: string; title: string; subtitle?: ReactNode; children: ReactNode; /** The /install page has its own, larger button. */ hideInstall?: boolean; /** false on the patients' pages. */ staff?: boolean }) {
  const theme = await currentTheme();
  const t = await getTranslations("auth");
  return (
    <div className="min-h-dvh bg-surface lg:grid lg:grid-cols-2">
      <div className="flex min-h-dvh min-w-0 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-border px-5 py-3.5 sm:px-8">
          <div className="flex items-center gap-3">
            {logo ? (
              <>
                <ClinicLogoMark src={logo} className="size-11" />
                <span aria-hidden className="h-5 w-px bg-border" />
                <span className="text-[0.8125rem] text-text-3">ITop Med</span>
              </>
            ) : (
              <>
                <BrandMark className="size-9" />
                <span className="text-[1rem] font-semibold tracking-[-0.01em]">ITop Med</span>
              </>
            )}
          </div>
          <div className="w-full min-w-0 min-[480px]:w-[19.5rem]">
            <Preferences theme={theme} compact />
          </div>
        </header>
        <main id="main" className="flex flex-1 justify-center px-5 py-10 sm:items-center sm:px-8">
          <div className="animate-rise w-full max-w-[25rem]">
            <div className="mb-7 text-center">
              {eyebrow ? <p className="mb-1.5 text-[0.8125rem] font-medium text-text-3">{eyebrow}</p> : null}
              <h1 className="text-balance text-[1.75rem] font-semibold leading-tight tracking-[-0.02em]">{title}</h1>
              {subtitle ? <p className="mt-2 text-pretty text-[0.875rem] leading-relaxed text-text-2">{subtitle}</p> : null}
            </div>
            {children}
            {hideInstall ? null : (
              <>
                <div className="mt-6 border-t border-border pt-6 empty:hidden">
                  <InstallApp variant="row" />
                </div>
                <ForgetTypedForms />
              </>
            )}
          </div>
        </main>
        <footer className="border-t border-border px-5 py-4 text-[0.8125rem] text-text-3 sm:px-8">© {new Date().getFullYear()} ITop Med</footer>
      </div>
      <aside className="auth-canvas sticky top-0 hidden h-dvh flex-col justify-between overflow-hidden border-l border-border p-10 text-white lg:flex xl:p-12">
        <span />
        <Pulse />
        <div className="max-w-md">
          {staff ? (
            <>
              <p className="text-[0.71875rem] font-medium uppercase tracking-[0.12em] text-white/70">{t("panelLabel")}</p>
              <p className="mt-2.5 text-balance text-[1.75rem] font-semibold leading-tight tracking-[-0.01em]">{t("panelTitle")}</p>
              <p className="mt-2 text-[0.875rem] text-white/75">{t("panelText")}</p>
            </>
          ) : (
            <p className="text-balance text-[1.75rem] font-semibold leading-tight tracking-[-0.01em]">{eyebrow ?? title}</p>
          )}
        </div>
      </aside>
    </div>
  );
}

/** One quiet heart trace across the canvas (decoration only, it does not move). */
function Pulse() {
  const beat = "h40 q10 -22 20 0 h14 l7 16 l14 -128 l17 196 l12 -84 h22 q18 -34 36 0 h44";
  return (
    <svg aria-hidden viewBox="0 0 678 240" fill="none" className="-mx-10 w-[calc(100%+5rem)] xl:-mx-12 xl:w-[calc(100%+6rem)]">
      <defs>
        <linearGradient id="auth-pulse" x1="0" x2="678" y1="0" y2="0" gradientUnits="userSpaceOnUse">
          <stop stopColor="#38bdf8" stopOpacity="0.05" />
          <stop offset="0.5" stopColor="#38bdf8" stopOpacity="0.6" />
          <stop offset="1" stopColor="#38bdf8" stopOpacity="0.05" />
        </linearGradient>
        <radialGradient id="auth-glow">
          <stop stopColor="#38bdf8" stopOpacity="0.55" />
          <stop offset="1" stopColor="#38bdf8" stopOpacity="0" />
        </radialGradient>
      </defs>
      <path d={`M0 140 ${beat} ${beat} ${beat}`} stroke="url(#auth-pulse)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="408" cy="140" r="14" fill="url(#auth-glow)" />
      <circle cx="408" cy="140" r="3" fill="#38bdf8" fillOpacity="0.8" />
    </svg>
  );
}
