"use client";

import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { use, type ReactNode } from "react";
import type { Locale } from "./config";

/**
 * The texts client components show. They used to travel inside every page and
 * every background refresh (~270 KB, ~85 KB compressed, each time); now the
 * browser loads one file per language, named by its content, once per version,
 * and keeps it (public/sw.js keeps it for offline work too).
 */
const LOAD: Record<Locale, () => Promise<{ default: unknown }>> = {
  "uz-Latn": () => import("../../messages/uz-Latn.json"),
  "uz-Cyrl": () => import("../../messages/uz-Cyrl.json"),
  ru: () => import("../../messages/ru.json"),
  en: () => import("../../messages/en.json"),
};

const loaded = new Map<Locale, Promise<AbstractIntlMessages>>();

/** One promise per language (React's use() needs the same one every time); a dropped download is tried again. */
function messagesOf(locale: Locale): Promise<AbstractIntlMessages> {
  let p = loaded.get(locale);
  if (!p) {
    const get = () => LOAD[locale]().then((m) => m.default as AbstractIntlMessages);
    p = get().catch(() => new Promise((r) => setTimeout(r, 800)).then(get));
    p.catch(() => loaded.delete(locale));
    loaded.set(locale, p);
  }
  return p;
}

export function MessagesProvider({ locale, timeZone, children }: { locale: Locale; timeZone: string; children: ReactNode }) {
  return (
    <NextIntlClientProvider locale={locale} timeZone={timeZone} messages={use(messagesOf(locale))}>
      {children}
    </NextIntlClientProvider>
  );
}
