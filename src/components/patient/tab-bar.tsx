"use client";

import { CalendarDays, FlaskConical, House, Pill } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { usePathname } from "next/navigation";
import { cx } from "../ui/primitives";

const ICONS = { home: House, visits: CalendarDays, results: FlaskConical, medicines: Pill } as const;
export type PatientTab = { key: keyof typeof ICONS; href: string; label: string; exact?: boolean };

/**
 * The patient app's four places, always at the bottom of the screen with big
 * icons and words (no menu to open). Telegram's own bottom inset is respected.
 */
export function PatientTabBar({ tabs, label }: { tabs: PatientTab[]; label: string }) {
  const path = usePathname();
  return (
    <nav aria-label={label} className="fixed inset-x-0 bottom-0 z-30 print:hidden border-t border-pa-line bg-pa-card pb-[max(env(safe-area-inset-bottom),var(--tg-bottom,0px))]">
      <ul className="mx-auto grid max-w-xl grid-cols-4">
        {tabs.map((tab) => {
          const Icon = ICONS[tab.key];
          const active = tab.exact ? path === tab.href : path === tab.href || path.startsWith(`${tab.href}/`);
          return (
            <li key={tab.key}>
              <Link href={tab.href} aria-current={active ? "page" : undefined} className={cx("flex min-h-[68px] flex-col items-center justify-center gap-1 px-1 text-[0.8125rem] font-semibold", active ? "text-pa-brand" : "text-pa-ink-3")}>
                <span className={cx("grid h-8 w-14 place-items-center rounded-full transition-colors", active && "bg-pa-brand-soft")}>
                  <Icon aria-hidden className="size-[22px]" strokeWidth={active ? 2.4 : 2} />
                </span>
                <span className="max-w-full truncate">{tab.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
