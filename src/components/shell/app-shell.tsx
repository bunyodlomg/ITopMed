import { LogOut, Menu, Printer, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { InstallApp } from "../install-app";
import { AccountMenu } from "./account-menu";
import { HelpTips, HelpToggle } from "./help-tips";
import { CommandPalette, PaletteTrigger, type PaletteProps } from "./command-palette";
import { RailForm, RailLink, RailNav, SectionRail, SectionTopNav, TopNav } from "./frame-nav";
import { MobileTabBar } from "./mobile-tab-bar";
import { NavLinks, type NavGroup, type NavItem } from "./nav-links";
import { Preferences } from "./preferences";
import { cx } from "../ui/primitives";
import { BrandMark } from "../brand";
import { BackNav } from "./back-nav";

export async function currentTheme(): Promise<"light" | "dark" | "system"> {
  const v = (await cookies()).get("itm_theme")?.value;
  return v === "light" || v === "dark" ? v : "system";
}

export type TextSize = "normal" | "large" | "xl";
export async function currentTextSize(): Promise<TextSize> {
  const v = (await cookies()).get("itm_text")?.value;
  return v === "large" || v === "xl" ? v : "normal";
}

const Mark = BrandMark;

/** The clinic's own logo in a round white badge (header and phone menu). */
function ClinicLogo({ src, className = "size-10" }: { src: string; className?: string }) {
  return (
    <span aria-hidden className={`grid shrink-0 place-items-center overflow-hidden rounded-full bg-white shadow-control ring-1 ring-border ${className}`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- the clinic's logo, served by its own cached route */}
      <img src={src} alt="" className="size-[80%] object-contain" />
    </span>
  );
}

/** In a clinic the clinic is the brand (its logo and name, large); ITop Med is the small print. */
function Brand({ context, logo }: { context: string; logo?: string | null }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      {logo ? <ClinicLogo src={logo} /> : <Mark />}
      <div className="min-w-0 leading-tight">
        {logo ? (
          <>
            <p className="truncate text-[1rem] font-bold tracking-[-0.02em]">{context}</p>
            <p className="text-[0.75rem] text-text-3">ITop Med</p>
          </>
        ) : (
          <>
            <p className="text-[1rem] font-bold tracking-[-0.02em]">ITop Med</p>
            <p className="truncate text-[0.75rem] text-text-3">{context}</p>
          </>
        )}
      </div>
    </div>
  );
}

/** At most this many screens fit the top capsule; the rest go to the icon rail. */
const TOP_MAX = 6;

/**
 * Workspace chrome. Desktop: one large rounded frame on the grey ground — top bar
 * (brand, the primary screens as a capsule with the current one as the ink pill,
 * the person's chip) and a left rail of capsules (appearance, the remaining
 * sections as icons with tooltips, security + sign out). Phones and tablets: a
 * header with the full labelled menu (native <details>) and the bottom tab bar.
 */
export async function AppShell({
  context,
  nav,
  navGroups,
  user,
  signOut,
  securityHref,
  printersHref,
  children,
  banner,
  primary,
  modeSwitch,
  palette,
  logo,
  help,
}: {
  context: string;
  /** The clinic's logo (its cached route): the clinic becomes the brand in the header. */
  logo?: string | null;
  nav: NavItem[];
  /** Titled sections of the navigation (items name theirs with `group`); used by the phone menu. */
  navGroups?: NavGroup[];
  user: { name: string; detail: string };
  signOut: () => Promise<void>;
  /** Account security page (password). */
  securityHref?: string;
  /** Printers of this computer: for everyone who prints, whatever their role. */
  printersHref?: string;
  children: ReactNode;
  banner?: ReactNode;
  /** Up to 4 primary screens for the phone/tablet bottom bar. */
  primary?: NavItem[];
  /** The owner-doctor's Doctor / Admin switch (top bar and phone menu). */
  modeSwitch?: ReactNode;
  /** Quick search (Ctrl/⌘ + K): pages, actions and, when allowed, patients. */
  palette?: PaletteProps;
  /** Help mode: what each screen of the menu is for, by its address (shown on pointing when help is on). */
  help?: Record<string, string>;
}) {
  const t = await getTranslations();
  const [theme, textSize] = await Promise.all([currentTheme(), currentTextSize()]);
  // Sections mode: every group has a rail icon → the rail lists sections and the
  // top bar the pages of the current one. Otherwise: first screens on top, rest in the rail.
  const sections = !!navGroups?.length && navGroups.every((g) => g.icon);
  const top = nav.length <= TOP_MAX ? nav : nav.slice(0, TOP_MAX - 1);
  const rail = nav.slice(top.length);

  return (
    // One normal page scroll everywhere (wheel, touchpad, keyboard, scrollbar at the window
    // edge, back/forward keep the position). On desktop the top bar and the rail stay in place
    // as sticky chrome while the page moves under them.
    <div data-shell-root className="min-h-dvh lg:px-3 lg:pb-3 xl:px-4 xl:pb-4">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-surface focus:px-4 focus:py-2 focus:shadow-pop">
        {t("a11y.skipToContent")}
      </a>

      <div data-frame className="mx-auto min-h-dvh max-w-[1680px] bg-frame lg:min-h-[calc(100dvh-0.75rem)] lg:rounded-b-[40px] lg:bg-frame lg:px-6 xl:min-h-[calc(100dvh-1rem)] xl:px-8">
        {/* Desktop top bar */}
        <header data-chrome className="hidden shrink-0 items-center gap-3 lg:sticky lg:top-0 lg:z-30 lg:-mx-6 lg:flex lg:bg-frame lg:px-6 lg:pb-4 lg:pt-4 xl:-mx-8 xl:px-8 xl:pt-5">
          <BackNav home={nav[0]?.href ?? "/"} menu={nav.map((n) => n.href)} label={t("common.back")} />
          <Link href={nav[0]?.href ?? "/"} className="flex h-14 min-w-0 shrink-0 items-center gap-3 rounded-full bg-surface py-2 pl-2 pr-2 shadow-control xl:max-w-[260px] xl:pr-5">
            {logo ? <ClinicLogo src={logo} /> : <Mark />}
            <span className="hidden min-w-0 leading-tight xl:block">
              {logo ? (
                <>
                  <span className="block truncate text-[1rem] font-bold tracking-[-0.02em]">{context}</span>
                  <span className="block text-[0.75rem] text-text-3">ITop Med</span>
                </>
              ) : (
                <>
                  <span className="block text-[1rem] font-bold tracking-[-0.02em]">ITop Med</span>
                  <span className="block truncate text-[0.75rem] text-text-3">{context}</span>
                </>
              )}
            </span>
            <span className="sr-only xl:hidden">{context} · ITop Med</span>
          </Link>
          <div className="flex min-w-[10rem] flex-1">
            {sections ? <SectionTopNav items={nav} groups={navGroups!} label={t("a11y.mainNav")} /> : <TopNav items={top} label={t("a11y.mainNav")} />}
          </div>
          {palette ? (
            <span data-help={help ? t("help.search") : undefined} className="contents">
              <PaletteTrigger />
            </span>
          ) : null}
          {help ? <HelpToggle /> : null}
          {modeSwitch ? (
            <span data-help={help ? t("help.mode") : undefined} className="contents">
              {modeSwitch}
            </span>
          ) : null}
          <AccountMenu name={user.name} detail={user.detail} signOut={signOut} securityHref={securityHref} printersHref={printersHref} theme={theme} textSize={textSize} />
        </header>

        {/* Phone / tablet header */}
        {/* Only the menu button opens the menu: the brand and the search are separate controls
            (a screen reader hears three things, not one long button with a button inside). */}
        <div data-chrome className="sticky top-0 z-30 bg-frame lg:hidden">
          <div className="relative flex h-16 items-center gap-3 px-4">
            <BackNav compact home={nav[0]?.href ?? "/"} menu={nav.map((n) => n.href)} label={t("common.back")} />
            <Brand context={context} logo={logo} />
            {palette ? (
              <span className="ml-auto">
                <PaletteTrigger compact />
              </span>
            ) : null}
            {help ? <HelpToggle compact /> : null}
            <details className={palette ? "group" : "group ml-auto"}>
              <summary className="grid size-11 shrink-0 cursor-pointer list-none place-items-center rounded-full bg-surface text-text-2 shadow-control group-open:bg-accent-solid group-open:text-on-accent [&::-webkit-details-marker]:hidden">
                <Menu aria-hidden className="size-5" />
                <span className="sr-only">{t("a11y.openMenu")}</span>
              </summary>
              <div className="animate-drop absolute inset-x-0 top-full max-h-[calc(100dvh-4rem)] space-y-4 overflow-y-auto border-t border-border bg-frame px-4 pb-5 pt-4 shadow-pop">
            {modeSwitch}
            <NavLinks items={nav} groups={navGroups} label={t("a11y.mainNav")} />
            <div className="space-y-2.5 rounded-[24px] bg-surface p-3">
              <InstallApp />
              <Preferences theme={theme} textSize={textSize} />
              <div className="flex items-center gap-2 px-1 pt-1">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[0.875rem] font-semibold">{user.name}</p>
                  <p className="truncate text-[0.75rem] text-text-3">{user.detail}</p>
                </div>
                {printersHref ? (
                  <Link href={printersHref} aria-label={t("printers.title")} className="grid size-11 shrink-0 place-items-center rounded-full bg-tile text-text-2 hover:text-text">
                    <Printer aria-hidden className="size-[18px]" />
                  </Link>
                ) : null}
                {securityHref ? (
                  <Link href={securityHref} aria-label={t("common.accountSecurity")} className="grid size-11 shrink-0 place-items-center rounded-full bg-tile text-text-2 hover:text-text">
                    <ShieldCheck aria-hidden className="size-[18px]" />
                  </Link>
                ) : null}
                <form action={signOut}>
                  <button type="submit" aria-label={t("common.signOut")} className="grid size-11 place-items-center rounded-full bg-tile text-text-2 hover:text-text">
                    <LogOut aria-hidden className="size-[18px]" />
                  </button>
                </form>
              </div>
            </div>
          </div>
            </details>
          </div>
        </div>

        <div className="lg:mt-2 lg:flex lg:gap-6 xl:gap-8">
          {/* Desktop rail */}
          <aside data-chrome className="hidden w-14 shrink-0 flex-col items-center justify-between gap-3 pb-6 lg:sticky lg:top-24 lg:flex lg:h-[calc(100dvh-6.5rem)] lg:self-start">
            <span aria-hidden />
            <div className="flex min-h-0 flex-1 flex-col justify-center">
              {sections ? <SectionRail items={nav} groups={navGroups!} label={t("a11y.sectionsNav")} /> : <RailNav items={rail} label={t("a11y.sectionsNav")} />}
            </div>
            <div className="flex flex-col gap-1 rounded-full bg-surface p-1.5 shadow-control">
              {printersHref ? <RailLink href={printersHref} label={t("printers.title")} icon="printer" /> : null}
              {securityHref ? <RailLink href={securityHref} label={t("common.accountSecurity")} icon="security" /> : null}
              <RailForm action={signOut} label={t("common.signOut")} icon="signOut" />
            </div>
          </aside>

          <main id="main" className={cx("min-w-0 flex-1", primary && primary.length > 1 && "pb-[calc(56px+env(safe-area-inset-bottom))] lg:pb-0")}>
            {banner}
            <div className="page-enter px-4 pb-8 pt-2 sm:px-6 lg:px-0 lg:pb-6 lg:pt-1">{children}</div>
          </main>
        </div>
      </div>
      {palette ? <CommandPalette {...palette} /> : null}
      {help ? <HelpTips byHref={help} /> : null}
      {primary ? <MobileTabBar items={primary.slice(0, 4)} label={t("a11y.mainNav")} /> : null}
    </div>
  );
}
