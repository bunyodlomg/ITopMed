"use client";

import { Globe, Moon, Sun, SunMoon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useId, useTransition, type ReactNode } from "react";
import { setLocaleAction, setTextSizeAction, setThemeAction } from "@/app/actions/preferences";
import { LOCALES, LOCALE_NATIVE_NAMES } from "@/i18n/config";
import { cx } from "../ui/primitives";

const selectClass =
  "h-9 w-full appearance-none rounded-[var(--radius-control)] border border-border-strong bg-surface pr-3 text-[0.8125rem] font-medium text-text hover:bg-surface-2 focus:outline-none focus:ring-[3px] focus:ring-[var(--focus-field)]";

/** Language + appearance controls. Plain forms, so they also work before hydration. */
export function Preferences({ theme, compact, textSize }: { theme: "light" | "dark" | "system"; compact?: boolean; /** Shown when given (signed-in menus). */ textSize?: "normal" | "large" | "xl" }) {
  const t = useTranslations("common");
  const locale = useLocale();
  const [pending, start] = useTransition();
  const uid = useId(); // rendered in the account menu and the phone menu: ids must differ
  const ThemeIcon = theme === "dark" ? Moon : theme === "light" ? Sun : SunMoon;

  return (
    <div className={cx("flex gap-2", compact ? "flex-row" : "flex-col")} aria-busy={pending}>
      <form action={setLocaleAction} className="relative min-w-0 flex-1">
        <label className="sr-only" htmlFor={`${uid}-locale`}>
          {t("language")}
        </label>
        <Globe aria-hidden className={cx("pointer-events-none absolute top-1/2 size-4 -translate-y-1/2 text-text-3", compact ? "left-2.5" : "left-3")} />
        <select
          id={`${uid}-locale`}
          name="locale"
          defaultValue={locale}
          className={cx(selectClass, compact ? "pl-8 pr-7 text-[0.78125rem]" : "pl-9")}
          onChange={(e) => {
            const fd = new FormData();
            fd.set("locale", e.currentTarget.value);
            start(async () => {
              await setLocaleAction(fd);
              // A full reload: every screen, menu and cached page comes back in the new language.
              window.location.reload();
            });
          }}
        >
          {LOCALES.map((l) => (
            <option key={l} value={l} lang={l}>
              {LOCALE_NATIVE_NAMES[l]}
            </option>
          ))}
        </select>
        <noscript>
          <button type="submit">{t("save")}</button>
        </noscript>
      </form>
      {compact ? (
        <form action={setThemeAction} className="relative min-w-0 flex-1">
          <label className="sr-only" htmlFor={`${uid}-theme`}>
            {t("theme")}
          </label>
          <ThemeIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-text-3" />
          <select
            id={`${uid}-theme`}
            name="theme"
            defaultValue={theme}
            className={cx(selectClass, "pl-8 pr-7 text-[0.78125rem]")}
            onChange={(e) => {
              const fd = new FormData();
              fd.set("theme", e.currentTarget.value);
              start(() => setThemeAction(fd));
            }}
          >
            <option value="system">{t("themeSystem")}</option>
            <option value="light">{t("themeLight")}</option>
            <option value="dark">{t("themeDark")}</option>
          </select>
        </form>
      ) : (
        <Segments
          action={setThemeAction}
          name="theme"
          label={t("theme")}
          value={theme}
          options={[
            { value: "light", label: t("themeLight"), icon: <Sun aria-hidden className="size-4" /> },
            { value: "dark", label: t("themeDark"), icon: <Moon aria-hidden className="size-4" /> },
            { value: "system", label: t("themeSystem"), icon: <SunMoon aria-hidden className="size-4" /> },
          ]}
        />
      )}
      {textSize ? (
        <Segments
          action={setTextSizeAction}
          name="text"
          label={t("textSize")}
          value={textSize}
          options={[
            { value: "normal", label: t("textNormal"), icon: <span aria-hidden className="text-[0.8125rem] font-semibold">A</span> },
            { value: "large", label: t("textLarge"), icon: <span aria-hidden className="text-[1rem] font-semibold">A</span> },
            { value: "xl", label: t("textXl"), icon: <span aria-hidden className="text-[1.25rem] font-semibold">A</span> },
          ]}
        />
      ) : null}
    </div>
  );
}

/** A few choices side by side, one press each. Submit buttons, so they work before hydration too. */
function Segments({ action, name, label, value, options }: { action: (fd: FormData) => Promise<void>; name: string; label: string; value: string; options: { value: string; label: string; icon: ReactNode }[] }) {
  return (
    <form action={action} role="group" aria-label={label} className="flex gap-1 rounded-[var(--radius-control)] bg-surface-2 p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="submit"
          name={name}
          value={o.value}
          aria-label={o.label}
          aria-pressed={o.value === value}
          title={o.label}
          className={cx("grid h-9 min-w-0 flex-1 place-items-center rounded-[8px] leading-none focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[var(--focus)]", o.value === value ? "bg-surface text-accent shadow-control" : "text-text-2 hover:text-text")}
        >
          {o.icon}
        </button>
      ))}
    </form>
  );
}
