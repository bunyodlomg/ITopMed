import type { Metadata, Viewport } from "next";
import { Manrope } from "next/font/google";
import localFont from "next/font/local";
import { getLocale, getTimeZone } from "next-intl/server";
import { currentTextSize, currentTheme } from "@/components/shell/app-shell";
import { ServiceWorker } from "@/components/service-worker";
import { TelegramViewport } from "@/components/telegram-viewport";
import type { Locale } from "@/i18n/config";
import { MessagesProvider } from "@/i18n/messages-provider";
import "./globals.css";

const sans = Manrope({ subsets: ["latin", "latin-ext", "cyrillic", "cyrillic-ext"], variable: "--font-manrope", display: "swap" });

// Manrope has no Қ Ҳ Ғ; these six letters stand before it and are fetched only by a page that has them.
const uzbekLetters = localFont({
  src: [
    { path: "./fonts/uzbek-letters-400.ttf", weight: "400" },
    { path: "./fonts/uzbek-letters-500.ttf", weight: "500" },
    { path: "./fonts/uzbek-letters-600.ttf", weight: "600" },
    { path: "./fonts/uzbek-letters-700.ttf", weight: "700" },
    { path: "./fonts/uzbek-letters-800.ttf", weight: "800" },
  ],
  variable: "--font-uzbek",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [{ prop: "unicode-range", value: "U+0492-0493, U+049A-049B, U+04B2-04B3" }],
});

export const metadata: Metadata = {
  title: { default: "ITop Med", template: "%s · ITop Med" },
  description: "ITop Med — healthcare management platform",
  applicationName: "ITop Med",
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: "ITop Med", statusBarStyle: "default" },
  formatDetection: { telephone: false, email: false, address: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#eef1f5" },
    { media: "(prefers-color-scheme: dark)", color: "#0e0f12" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [locale, timeZone, theme, textSize] = await Promise.all([getLocale(), getTimeZone(), currentTheme(), currentTextSize()]);
  return (
    <html lang={locale} data-theme={theme === "system" ? undefined : theme} data-text={textSize === "normal" ? undefined : textSize} className={`${sans.variable} ${uzbekLetters.variable}`} suppressHydrationWarning>
      <body>
        {/* The app has its own dark theme: the Dark Reader extension must not repaint it (it turned the light theme dark). */}
        <meta name="darkreader-lock" />
        <MessagesProvider locale={locale as Locale} timeZone={timeZone}>
          {children}
        </MessagesProvider>
        <ServiceWorker />
        <TelegramViewport />
      </body>
    </html>
  );
}
