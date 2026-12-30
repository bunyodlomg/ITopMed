import { LogOut, Menu, Printer, ShieldCheck } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { cookies } from "next/headers";
import { getTranslations } from "next-intl/server";
import type { ReactNode } from "react";
import { InstallApp } from "../install-app";
import { AccountMenu } from "./account-menu";
import { HelpTips, HelpToggle } from "./help-tips";
import { CommandPalette, PaletteTrigger, type PaletteProps } from "./command-palette";
import { FocusCrumb, RailForm, RailLink, RailNav, SectionRail, SectionTopNav, SideLink, SideNav, TopNav } from "./frame-nav";
import { MobileTabBar } from "./mobile-tab-bar";
import { NavLinks, type NavGroup, type NavItem } from "./nav-links";
import { Preferences } from "./preferences";
import { cx } from "../ui/primitives";
import { BrandMark } from "../brand";
import { BackNav } from "./back-nav";
import { RouteProgress } from "./route-progress";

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

/** The clinic's own logo, unboxed in the header (on white in the dark theme too, so dark lettering stays readable). */
function ClinicLogo({ src }: { src: string }) {
  return (
    <span aria-hidden className="flex h-10 shrink-0 items-center rounded-[6px] bg-white px-1">
      {/* eslint-disable-next-line @next/next/no-img-element -- the clinic's logo, served by its own cached route */}
      <img src={src} alt="" className="max-h-9 w-auto max-w-[8.5rem] object-contain sm:max-w-[9.5rem]" />
    </span>
  );
}

/** In a clinic the clinic is the brand (its logo); ITop Med is the small print after a hairline. */
function Brand({ context, logo }: { context: string; logo?: string | null }) {
  if (logo) {
    return (
      <span className="flex min-w-0 items-center gap-3" title={context}>
        <ClinicLogo src={logo} />
        <span aria-hidden className="hidden h-5 w-px shrink-0 bg-border sm:block" />
        <span className="hidden shrink-0 text-[0.8125rem] text-text-3 sm:block">ITop Med</span>
        <span className="sr-only">{context}</span>
      </span>
    );
  }
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      <Mark className="size-9" />
      <span className="min-w-0 leading-tight">
        <span className="block text-[0.9375rem] font-semibold">ITop Med</span>
        <span className="block truncate text-[0.75rem] text-text-3">{context}</span>
      </span>
    </span>
  );
}

/** At most this many screens stand in the tab row; the rest go to the icon rail. */
const TOP_MAX = 6;

/**
 * Workspace chrome. Desktop: one flat white header across the window — a utility row
 * (brand, search, help, Doctor / Admin, the person) and a row of tabs (the pages of the
 * current section) — and a rail on the left edge (the sections, then printers, security
 * and sign-out). Phones and tablets: a header with the full labelled menu (native
 * <details>) and the bottom tab bar.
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
  wide,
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
  /** Administrators: the menu on the left has names, not icons alone; only a section's pages stand as tabs. */
  wide?: boolean;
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
    <div data-shell-root className="min-h-dvh">
      <RouteProgress />
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-[6px] focus:bg-surface focus:px-4 focus:py-2 focus:shadow-pop">
        {t("a11y.skipToContent")}
      </a>

      <div data-frame className="min-h-dvh bg-frame">
        {/* Desktop top bar */}
        <header data-chrome className="sticky top-0 z-30 hidden border-b border-border bg-surface lg:block">
          <div className="flex h-16 items-center gap-2 px-3 sm:gap-3 sm:px-4 xl:px-5">
            <BackNav home={nav[0]?.href ?? "/"} menu={nav.map((n) => n.href)} label={t("common.back")} />
            <Link href={nav[0]?.href ?? "/"} className="flex min-w-0 shrink-0 items-center rounded-[8px]">
              <Brand context={context} logo={logo} />
            </Link>
            {sections ? <FocusCrumb items={nav} /> : null}
            <span className="flex-1" />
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
            <span aria-hidden className="mx-1 h-6 w-px shrink-0 bg-border" />
            <AccountMenu name={user.name} detail={user.detail} place={logo ? context : undefined} signOut={signOut} securityHref={securityHref} printersHref={printersHref} theme={theme} textSize={textSize} />
          </div>
          {sections ? <SectionTopNav items={nav} groups={navGroups!} label={t("a11y.mainNav")} wide={wide} /> : wide ? null : <TopNav items={top} label={t("a11y.mainNav")} />}
        </header>

        {/* Phone / tablet header */}
        {/* Only the menu button opens the menu: the brand and the search are separate controls
            (a screen reader hears three things, not one long button with a button inside). */}
        <div data-chrome className="sticky top-0 z-30 border-b border-border bg-surface lg:hidden">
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
              <summary className="grid size-11 shrink-0 cursor-pointer list-none place-items-center rounded-[8px] text-text-2 hover:bg-chip hover:text-text group-open:bg-accent-soft group-open:text-brand-ink [&::-webkit-details-marker]:hidden">
                <Menu aria-hidden className="size-5" />
                <span className="sr-only">{t("a11y.openMenu")}</span>
              </summary>
              <div className="animate-drop absolute inset-x-0 top-full max-h-[calc(100dvh-4rem)] space-y-4 overflow-y-auto border-t border-border bg-frame px-4 pb-5 pt-4 shadow-pop">
            {modeSwitch}
            <NavLinks items={nav} groups={navGroups} label={t("a11y.mainNav")} />
            <div className="space-y-2.5 rounded-[12px] bg-surface p-3">
              <InstallApp />
              <Preferences theme={theme} textSize={textSize} />
              <div className="flex items-center gap-2 px-1 pt-1">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[0.875rem] font-semibold">{user.name}</p>
                  <p className="truncate text-[0.75rem] text-text-3">{user.detail}</p>
                </div>
                {printersHref ? (
                  <Link href={printersHref} aria-label={t("printers.title")} className="grid size-11 shrink-0 place-items-center rounded-[8px] bg-tile text-text-2 hover:text-text">
                    <Printer aria-hidden className="size-[18px]" />
                  </Link>
                ) : null}
                {securityHref ? (
                  <Link href={securityHref} aria-label={t("common.accountSecurity")} className="grid size-11 shrink-0 place-items-center rounded-[8px] bg-tile text-text-2 hover:text-text">
                    <ShieldCheck aria-hidden className="size-[18px]" />
                  </Link>
                ) : null}
                <form action={signOut}>
                  <button type="submit" aria-label={t("common.signOut")} className="grid size-11 place-items-center rounded-[8px] bg-tile text-text-2 hover:text-text">
                    <LogOut aria-hidden className="size-[18px]" />
                  </button>
                </form>
              </div>
            </div>
          </div>
            </details>
          </div>
        </div>

        <div className="lg:flex">
          {/* Desktop rail */}
          {wide ? (
            <aside data-chrome className="hidden w-60 shrink-0 flex-col justify-between gap-3 border-r border-border bg-surface px-3 py-4 lg:sticky lg:top-[var(--bar-h)] lg:flex lg:h-[calc(100dvh-var(--bar-h))] lg:self-start">
              <div className="scroll-quiet min-h-0 flex-1 overflow-y-auto">
                <SideNav items={nav} groups={sections ? navGroups : undefined} label={t("a11y.sectionsNav")} />
              </div>
              <div className="space-y-0.5 border-t border-border pt-3">
                {printersHref ? <SideLink href={printersHref} label={t("printers.title")} icon="printer" /> : null}
                {securityHref ? <SideLink href={securityHref} label={t("common.accountSecurity")} icon="security" /> : null}
              </div>
            </aside>
          ) : (
          <aside data-chrome className="hidden w-[4.5rem] shrink-0 flex-col items-center justify-between gap-3 border-r border-border bg-surface py-4 lg:sticky lg:top-[var(--bar-h)] lg:flex lg:h-[calc(100dvh-var(--bar-h))] lg:self-start">
            <div className="flex min-h-0 flex-1 flex-col">
              {sections ? <SectionRail items={nav} groups={navGroups!} label={t("a11y.sectionsNav")} /> : <RailNav items={rail} label={t("a11y.sectionsNav")} />}
            </div>
            <div className="flex flex-col gap-1.5 border-t border-border pt-3">
              {printersHref ? <RailLink href={printersHref} label={t("printers.title")} icon="printer" /> : null}
              {securityHref ? <RailLink href={securityHref} label={t("common.accountSecurity")} icon="security" /> : null}
              <RailForm action={signOut} label={t("common.signOut")} icon="signOut" />
            </div>
          </aside>
          )}

          <main id="main" className={cx("mx-auto min-w-0 max-w-[1680px] flex-1", primary && primary.length > 1 && "pb-[calc(56px+env(safe-area-inset-bottom))] lg:pb-0")}>
            {banner}
            <div className="page-enter px-4 pb-8 pt-4 sm:px-6 lg:pt-5 xl:px-8">{children}</div>
          </main>
        </div>
      </div>
      {palette ? <CommandPalette {...palette} /> : null}
      {help ? <HelpTips byHref={help} /> : null}
      {primary ? <MobileTabBar items={primary.slice(0, 4)} label={t("a11y.mainNav")} /> : null}
    </div>
  );
}
