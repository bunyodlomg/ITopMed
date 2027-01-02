import { ConciergeBell, FileHeart, FileUp, UserPlus, Users } from "lucide-react";
import { IntentLink } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { moneyFormatter } from "@/components/money";
import { FreeVisitBadge } from "@/components/free-visit";
import { freeVisitsOf, seesFreeVisits } from "@/server/billing/rules";
import { formatBirthDate, patientName } from "@/components/patients";
import { Alert, Badge, ButtonLink, Card, CardHeader, EmptyState, PageHeader, Table, Td, Th, buttonClass } from "@/components/ui/primitives";
import { SearchBox } from "@/components/ui/search-box";
import { FilterChips, Toolbar, hrefWith } from "@/components/ui/toolbar";
import { requireClinic } from "@/server/auth/guards";
import { PatientBaseFigures, PatientBaseFilter, Pager } from "@/components/patient-base";
import { baseFilter, listPatientBase, patientBaseFigures } from "@/server/patients/base";
import { ageOn, listPatients, patientVisitSummaries, type PatientListFilter } from "@/server/patients/overview";
import { searchPatients } from "@/server/patients/patients";
import { todayMoney } from "@/server/reception/desk";
import { todayIn } from "@/server/scheduling/time";
import { Fresh } from "@/components/fresh";

/** Coming back shows the screen at once; <Fresh /> then brings it up to date. */
export const unstable_dynamicStaleTime = 300;

const FILTERS: (PatientListFilter | "all")[] = ["all", "mine", "recent", "today", "free", "debt", "new"];

/**
 * Patients: search (name, phone, card number, birth year or date, PINFL), or a
 * quick list — latest, today's, with an unpaid bill, new this month. Each row
 * shows what tells patients apart at the desk: age, phone, visits, the last
 * visit, today's queue and debt, with the next step one click away.
 */
export default async function PatientsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; f?: string; deleted?: string; sort?: string; sex?: string; age?: string; seen?: string; page?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug, "patients.read");
  const sp = await searchParams;
  const q = (sp.q ?? "").slice(0, 100).trim();
  const searching = q.length >= 2;
  const seesMoney = ctx.permissions.has("billing.read") || ctx.permissions.has("billing.charge");
  // Doctors start from the patients they have seen; the front desk from the latest registrations.
  const isClinician = ctx.permissions.has("emr.write");
  const offered = (f: PatientListFilter | "all") => (f !== "debt" || seesMoney) && (f !== "free" || seesFreeVisits(ctx)) && (f !== "mine" || isClinician);
  const fallback: PatientListFilter = isClinician && !ctx.permissions.has("queue.manage") ? "mine" : "recent";
  const filter = FILTERS.find((f) => f === sp.f && offered(f)) ?? fallback;
  // Everybody, page by page, with the base in figures above (on the first page, before a filter narrows it).
  const whole = baseFilter(sp);
  const wholeShown = !searching && filter === "all";
  const figuresShown = wholeShown && whole.page === 1;
  const [t, format, money] = await Promise.all([getTranslations(), getFormatter(), moneyFormatter()]);
  const [everybody, figures, listed] = await Promise.all([
    wholeShown ? listPatientBase(ctx, whole) : null,
    figuresShown ? patientBaseFigures(ctx) : null,
    searching ? searchPatients(ctx, q) : filter !== "all" ? listPatients(ctx, filter) : null,
  ]);
  const rows = everybody?.rows ?? listed ?? [];
  const ids = rows.map((r) => r.id);
  const [visits, freeVisits, debts] = await Promise.all([patientVisitSummaries(ctx, ids), freeVisitsOf(ctx, ids), seesMoney ? todayMoney(ctx, ids).then((m) => m.debt) : Promise.resolve(new Map<string, bigint>())]);
  const base = `/c/${ctx.tenant.slug}/patients`;
  const tz = ctx.tenant.timezone;
  const today = todayIn(tz);
  const toDesk = ctx.permissions.has("queue.manage");
  const toRecord = ctx.permissions.has("emr.read");
  // Clinical staff land on the medical record; the desk on the registration card (one tab apart).
  const nameHref = (id: string) => (toRecord && !toDesk ? `${base}/${id}/record` : `${base}/${id}`);
  const birth = await Promise.all(rows.map((p) => formatBirthDate(p.birthDate, p.birthYearOnly)));
  const current = { q: sp.q, f: sp.f };
  const wholeParams = { f: "all", sort: sp.sort, sex: whole.sex, age: whole.age, seen: whole.seen };
  const chips = FILTERS.filter(offered).map((f) => ({
    label: t(`clinic.patients.filter.${f}`),
    href: hrefWith(base, current, { f: f === fallback ? undefined : f, q: undefined }),
    active: !searching && f === filter,
  }));

  return (
    <>
      <Fresh />
      <PageHeader
        title={t("clinic.patients.title")}
        description={t("clinic.patients.subtitle")}
        action={
          <div className="flex flex-wrap gap-2">
            {ctx.permissions.has("emr.write") ? (
              <ButtonLink href={`${base}/import`} variant="secondary">
                <FileUp aria-hidden className="size-4" />
                {t("clinic.wordImport.button")}
              </ButtonLink>
            ) : null}
            {ctx.permissions.has("patients.create") ? (
              <ButtonLink href={toDesk ? `/c/${ctx.tenant.slug}/desk` : `${base}/new`}>
                <UserPlus aria-hidden className="size-4" />
                {t("clinic.patients.register")}
              </ButtonLink>
            ) : null}
          </div>
        }
      />
      {sp.deleted ? <div className="mb-4"><Alert tone="success">{t("clinic.patientDelete.deleted")}</Alert></div> : null}
      <Toolbar
        search={<SearchBox placeholder={t("clinic.patients.searchPlaceholder")} label={t("common.search")} clearLabel={t("common.clearSearch")} minLength={2} autoFocus />}
        filters={<FilterChips chips={chips} label={t("clinic.patients.filterLabel")} />}
      />
      <p className="-mt-1 mb-3 text-[0.78125rem] text-text-3">{t("clinic.patients.searchTips")}</p>
      {figures ? <PatientBaseFigures figures={figures} activeAge={whole.age} ageHref={(key) => hrefWith(base, wholeParams, { age: whole.age === key ? undefined : key })} /> : null}
      {wholeShown ? <PatientBaseFilter action={base} filter={whole} /> : null}
      <Card className="overflow-hidden">
        <CardHeader title={searching ? t("clinic.patients.resultsTitle", { count: rows.length }) : everybody ? t("clinic.base.listTitle", { count: everybody.total }) : t(`clinic.patients.filterTitle.${filter}`)} />
        {rows.length === 0 ? (
          <EmptyState icon={<Users className="size-6" />} title={searching ? t("clinic.patients.noResults") : t("clinic.patients.noneYet")} />
        ) : (
          <Table caption={t("clinic.patients.title")}>
            <thead>
              <tr>
                <Th>{t("clinic.patients.colPatient")}</Th>
                <Th>{t("clinic.patients.colBirth")}</Th>
                <Th>{t("clinic.patients.colPhone")}</Th>
                <Th>{t("clinic.patients.colVisits")}</Th>
                <Th>
                  <span className="sr-only">{t("common.actions")}</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p, i) => {
                const v = visits.get(p.id);
                const owes = debts.get(p.id) ?? 0n;
                return (
                  <tr key={p.id}>
                    <Td>
                      <IntentLink href={nameHref(p.id)} className="font-medium hover:text-accent">
                        {patientName(p)}
                      </IntentLink>
                      <p className="font-mono text-[0.75rem] text-text-3">{p.mrn}</p>
                      <div className="mt-1 flex flex-wrap gap-1.5">
                        {v?.today ? <Badge tone="accent">{t("clinic.patients.todayBadge")}</Badge> : null}
                        <FreeVisitBadge visits={freeVisits.get(p.id)} />
                        {owes > 0n ? <Badge tone="danger">{t("clinic.desk.debtShort", { amount: money(owes, ctx.tenant.currency) })}</Badge> : null}
                      </div>
                    </Td>
                    <Td label={t("clinic.patients.colBirth")} className="text-text-2">
                      <span className="block">{t("clinic.desk.age", { age: ageOn(p.birthDate, today) })}</span>
                      <span className="text-[0.78125rem] text-text-3">{birth[i]}</span>
                    </Td>
                    <Td label={t("clinic.patients.colPhone")} className="tabular-nums text-text-2">
                      {p.phone ?? "—"}
                    </Td>
                    <Td label={t("clinic.patients.colVisits")} className="text-text-2">
                      {v && v.visits > 0 && v.last ? (
                        <>
                          <span className="block text-text">{t("clinic.patients.visitsCount", { count: v.visits })}</span>
                          <span className="block text-[0.78125rem] text-text-3">
                            {t("clinic.patients.lastVisitShort", { date: format.dateTime(v.last.at, { dateStyle: "medium", timeZone: tz }), doctor: v.last.doctor })}
                          </span>
                        </>
                      ) : (
                        <span className="text-[0.8125rem] text-text-3">{v?.papers ? t("clinic.patients.seenOnPaper", { count: v.papers.count, date: format.dateTime(v.papers.last, { dateStyle: "medium", timeZone: tz }) }) : t("clinic.patients.noVisits")}</span>
                      )}
                      {v?.next ? <span className="block text-[0.78125rem] text-accent">{t("clinic.patients.nextVisit", { date: format.dateTime(v.next.at, { dateStyle: "medium", timeStyle: "short", timeZone: tz }) })}</span> : null}
                    </Td>
                    <Td className="text-right">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {toDesk ? (
                          visits.get(p.id)?.today ? (
                            // Already in today's queue: a second service is still possible, but say so instead of "To the queue" again.
                            <IntentLink href={`/c/${ctx.tenant.slug}/desk?patient=${p.id}`} className={buttonClass("ghost", "sm")}>
                              <ConciergeBell aria-hidden className="size-4" />
                              {t("clinic.patients.addService")}
                            </IntentLink>
                          ) : (
                            <IntentLink href={`/c/${ctx.tenant.slug}/desk?patient=${p.id}`} className={buttonClass("secondary", "sm")}>
                              <ConciergeBell aria-hidden className="size-4" />
                              {t("clinic.patients.toQueue")}
                            </IntentLink>
                          )
                        ) : null}
                        {toRecord && toDesk ? (
                          <IntentLink href={`${base}/${p.id}/record`} className={buttonClass("ghost", "sm")}>
                            <FileHeart aria-hidden className="size-4" />
                            {t("clinic.patients.recordShort")}
                          </IntentLink>
                        ) : null}
                      </div>
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        {everybody ? <Pager page={everybody.page} pages={everybody.pages} total={everybody.total} href={(p) => hrefWith(base, wholeParams, { page: p > 1 ? String(p) : undefined })} /> : null}
      </Card>
    </>
  );
}
