import { UserRound } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getTranslations } from "next-intl/server";
import { PatientTabBar } from "@/components/patient/tab-bar";
import { requirePatient } from "@/server/portal/guards";

/**
 * The patient app (portal in a browser, Mini App inside Telegram): its own
 * light white-and-blue look, not the staff workspace. A header with the clinic's
 * initial and name and the profile button, one narrow column of large cards,
 * four tabs at the bottom.
 */
export default async function PortalLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const p = await requirePatient(slug);
  const t = await getTranslations();
  const base = `/p/${p.tenant.slug}`;
  const initial = Array.from(p.tenant.name.trim())[0]?.toUpperCase() ?? "";
  return (
    <div className="patient-app min-h-dvh bg-pa-bg text-[1.0625rem] text-pa-ink">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-pa-card focus:px-4 focus:py-2">
        {t("a11y.skipToContent")}
      </a>
      <header className="mx-auto flex max-w-xl items-center justify-between gap-3 px-4 pb-2 pt-3 print:hidden">
        <Link href={base} className="flex min-h-11 min-w-0 items-center gap-2.5">
          <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-pa-brand-solid text-[1rem] font-bold text-pa-on-brand">
            {initial}
          </span>
          <span className="min-w-0 truncate text-[1.0625rem] font-bold text-pa-ink">{p.tenant.name}</span>
        </Link>
        <Link href={`${base}/account`} aria-label={t("portal.nav.account")} className="grid size-11 shrink-0 place-items-center rounded-full bg-pa-card text-pa-ink-2 ring-1 ring-pa-line">
          <UserRound aria-hidden className="size-5" />
        </Link>
      </header>
      <main id="main" className="mx-auto max-w-xl space-y-5 px-4 pb-[calc(7rem+var(--tg-bottom,0px))] pt-1">
        {children}
      </main>
      <PatientTabBar
        label={t("portal.title")}
        tabs={[
          { key: "home", href: base, label: t("patientApp.tab.home"), exact: true },
          { key: "visits", href: `${base}/appointments`, label: t("patientApp.tab.visits") },
          { key: "results", href: `${base}/results`, label: t("patientApp.tab.results") },
          { key: "medicines", href: `${base}/medicines`, label: t("patientApp.tab.medicines") },
        ]}
      />
    </div>
  );
}
