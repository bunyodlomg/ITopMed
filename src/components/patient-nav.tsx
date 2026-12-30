import { IntentLink as Link } from "@/components/ui/intent-link";
import { getTranslations } from "next-intl/server";

export type PatientTab = "about" | "summary" | "papers" | "visits" | "results" | "problems" | "vitals";

const RECORD_TABS: Exclude<PatientTab, "about">[] = ["summary", "papers", "visits", "results", "problems", "vitals"];

/**
 * One tab bar for everything about a patient, so the registration card and the
 * medical record read as one place: "About" (contacts, consents, portal) and,
 * for clinical staff, the record split into summary, visits, results,
 * diagnoses and measurements. Plain links: back/forward and new tabs work.
 */
export async function PatientNav({ slug, patientId, active, clinical, counts }: { slug: string; patientId: string; active: PatientTab; clinical: boolean; counts?: Partial<Record<PatientTab, number>> }) {
  const t = await getTranslations("clinic.patientNav");
  const base = `/c/${slug}/patients/${patientId}`;
  const tabs: { key: PatientTab; href: string }[] = [
    ...(clinical ? RECORD_TABS.map((k) => ({ key: k, href: k === "summary" ? `${base}/record` : k === "papers" ? `${base}/papers` : `${base}/record?tab=${k}` })) : []),
    { key: "about", href: base },
  ];
  return (
    <nav aria-label={t("label")} className="max-w-full overflow-x-auto pb-1">
      <ul className="flex min-w-max gap-1 rounded-[8px] bg-sunken p-0.5">
        {tabs.map((tab) => {
          const on = tab.key === active;
          const n = counts?.[tab.key];
          return (
            <li key={tab.key}>
              <Link
                href={tab.href}
                aria-current={on ? "page" : undefined}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-[6px] px-3.5 text-[0.84375rem] font-medium transition-colors ${on ? "bg-surface font-semibold text-brand-ink shadow-control" : "text-text-2 hover:bg-surface/60 hover:text-text"}`}
              >
                {t(tab.key)}
                {n ? <span className={`rounded-[6px] px-1.5 text-[0.75rem] tabular-nums ${on ? "bg-accent-soft text-accent-hover" : "bg-surface text-text-3"}`}>{n}</span> : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
