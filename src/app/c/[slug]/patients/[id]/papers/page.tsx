import { ChevronRight, FileText, Printer, Trash2 } from "lucide-react";
import { notFound, redirect } from "next/navigation";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { EarlierPaper } from "@/components/earlier-paper";
import { PaperStyle } from "@/components/paper";
import { PatientNav } from "@/components/patient-nav";
import { formatBirthDate, patientName } from "@/components/patients";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { Form, SubmitButton } from "@/components/ui/form";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { Alert, buttonClass, ButtonLink, Card, CardBody, PageHeader } from "@/components/ui/primitives";
import { paperGist, viewPaper } from "@/lib/paper-archive";
import { inScript, paperLocale } from "@/lib/uz-script";
import { requireClinic } from "@/server/auth/guards";
import { getLetterhead } from "@/server/clinic/branding";
import { printOnlyAtDesk } from "@/server/clinic/policy";
import { listTemplates } from "@/server/clinic/templates";
import { requestMeta } from "@/server/http";
import { patientPapers } from "@/server/import/word";
import { dmy } from "@/server/papers/visit-values";
import { ageOn } from "@/server/patients/overview";
import { instantToLocalDate, todayIn } from "@/server/scheduling/time";
import { DomainError } from "@/server/tenancy/provisioning";
import { deleteImportedPaperAction } from "../../../../../care-actions";

type Tr = (key: string, values?: Record<string, string | number>) => string;

/**
 * All of a patient's papers in one place, newest first by year and month: those from the doctor's Word
 * archive open right here on the clinic's own blank (?p=<id>, ?p=all to print them all), the program's
 * own visit papers and study reports open on their print pages. Medical-record rules apply; without a
 * care relationship the record page explains and offers break-the-glass.
 */
export default async function PatientPapersPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ p?: string }> }) {
  const [{ slug, id }, sp] = await Promise.all([params, searchParams]);
  const ctx = await requireClinic(slug, "emr.read");
  const s = ctx.tenant.slug;
  let data: Awaited<ReturnType<typeof patientPapers>>;
  try {
    data = await patientPapers(ctx, id, await requestMeta());
  } catch (e) {
    if (e instanceof DomainError && e.code === "errors.notFound") notFound();
    if (e instanceof DomainError && e.code === "errors.noCareRelationship") redirect(`/c/${s}/patients/${id}/record`);
    throw e;
  }
  const { patient, papers, visits, studies } = data;
  const [t, format, locale, head, atDesk] = await Promise.all([getTranslations(), getFormatter(), getLocale(), getLetterhead(ctx), printOnlyAtDesk(ctx)]);
  const canPrint = !atDesk || ctx.permissions.has("documents.print");
  const canWrite = ctx.permissions.has("emr.write");
  const template = canPrint && visits.length ? (await listTemplates(ctx, { kind: "DOCUMENT" }))[0] : undefined;
  const tz = ctx.tenant.timezone;
  const base = `/c/${s}/patients/${patient.id}`;
  const views = new Map(papers.map((p) => [p.id, viewPaper(p.text, [ctx.tenant.name, head.legalName])]));
  const all = sp.p === "all";
  const chosen = all ? papers : papers.filter((p) => p.id === sp.p).slice(0, 1);
  if (!chosen.length && papers[0]) chosen.push(papers[0]);

  const rows = [
    ...papers.map((p) => ({ id: p.id, at: p.paperDate, title: views.get(p.id)!.title || p.title, about: paperGist(views.get(p.id)!), href: `${base}/papers?p=${p.id}`, here: true })),
    ...visits.map((v) => ({ id: v.id, at: v.startedAt, title: template?.name ?? t("clinic.earlierPapers.visit"), about: "", href: template ? `/c/${s}/encounters/${v.id}/document/${template.id}` : `${base}/record?tab=visits`, here: false })),
    ...studies.map((r) => ({ id: r.id, at: r.performedAt, title: r.title, about: "", href: canPrint ? `/c/${s}/diagnostics/${r.id}/print` : `${base}/record?tab=results`, here: false })),
  ].sort((a, b) => +b.at - +a.at);
  const months = new Map<string, typeof rows>();
  for (const r of rows) {
    const m = format.dateTime(r.at, { month: "long", year: "numeric", timeZone: tz });
    months.set(m, [...(months.get(m) ?? []), r]);
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 print:max-w-none print:space-y-0">
      <div className="space-y-6 print:hidden">
        <PageHeader
          eyebrow={`${t("clinic.record.title")} · ${patient.mrn}`}
          title={patientName(patient)}
          description={`${t("clinic.desk.age", { age: ageOn(patient.birthDate, todayIn(tz)) })} · ${await formatBirthDate(patient.birthDate, patient.birthYearOnly)} · ${t(`sex.${patient.sex}`)}`}
          action={canWrite ? <ButtonLink href={`/c/${s}/patients/import?patient=${patient.id}`} variant="secondary" size="sm">{t("clinic.wordImport.addForPatient")}</ButtonLink> : null}
        />
        <PatientNav slug={s} patientId={patient.id} active="papers" clinical counts={{ papers: rows.length }} />
      </div>
      {rows.length === 0 ? (
        <Card><CardBody><p className="text-[0.875rem] text-text-2">{t("clinic.earlierPapers.none")}</p></CardBody></Card>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[19rem_minmax(0,1fr)] print:block">
          <nav aria-label={t("clinic.earlierPapers.list")} tabIndex={0} className="max-h-72 overflow-y-auto rounded-[16px] border border-border bg-surface p-2 lg:sticky lg:top-4 lg:max-h-[calc(100dvh-2rem)] lg:self-start print:hidden">
            {papers.length > 1 && canPrint ? (
              <Link href={`${base}/papers?p=all`} aria-current={all ? "page" : undefined} className={`flex min-h-10 items-center gap-2 rounded-[8px] px-3 text-[0.875rem] font-semibold ${all ? "bg-accent-soft text-accent-hover" : "text-accent hover:bg-surface-2"}`}>
                <Printer aria-hidden className="size-4" /> {t("clinic.earlierPapers.all", { count: papers.length })}
              </Link>
            ) : null}
            {[...months].map(([month, list]) => (
              <section key={month} aria-label={month}>
                <h2 className="px-3 pb-1 pt-3 text-[0.8125rem] font-semibold capitalize text-text-2">{month}</h2>
                <ul className="space-y-0.5">
                  {list.map((r) => {
                    const on = !all && r.id === chosen[0]?.id;
                    return (
                      <li key={r.id}>
                        <Link href={r.href} aria-current={on ? "page" : undefined} className={`flex items-start gap-2 rounded-[8px] px-3 py-2 text-[0.875rem] leading-snug ${on ? "bg-accent-soft" : "hover:bg-surface-2"}`}>
                          <FileText aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
                          <span className="min-w-0 flex-1">
                            <span className="block font-semibold tabular-nums">{format.dateTime(r.at, { day: "numeric", month: "long", timeZone: tz })}</span>
                            <span className="block break-words">{r.title}</span>
                            {r.about ? <span className="line-clamp-2 break-words text-[0.8125rem] text-text-2">{r.about}</span> : null}
                          </span>
                          {r.here ? null : <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-text-3" />}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </nav>
          <div className="min-w-0 space-y-4 print:space-y-0">
            {chosen.length ? (
              <>
                <PaperStyle width="a4" />
                <style>{"@media print { article.paper ~ article.paper { break-before: page; } }"}</style>
                {canPrint ? (
                  <div className="flex justify-end print:hidden">
                    <AutoPrint />
                    <PrintButton label={t("clinic.rx.printNow")} editable={!all} />
                  </div>
                ) : null}
                {await Promise.all(chosen.map(async (p) => {
                  const v = views.get(p.id)!;
                  const pl = paperLocale(locale, p.text);
                  const tp = (await getTranslations({ locale: pl })) as unknown as Tr;
                  const name = v.person ? [v.person.lastName, v.person.firstName, v.person.middleName].filter(Boolean).join(" ") : inScript(pl, patientName(patient));
                  const year = v.person?.birthYear ?? patient.birthDate.getUTCFullYear();
                  return <EarlierPaper key={p.id} view={v} who={`${name}, ${year}`} date={dmy(p.paperDate, tz)} head={head} t={tp} mapLabel={t("clinic.settings.locationQrLabel")} watermark={!all} />;
                }))}
                {!all ? chosen.map((p) => {
                  const written = views.get(p.id)!.writtenDate;
                  return (
                    <div key={p.id} className="space-y-3 print:hidden">
                      {written && written !== instantToLocalDate(p.paperDate, tz) ? <Alert tone="neutral">{t("clinic.earlierPapers.otherDate", { date: written.split("-").reverse().join(".") })}</Alert> : null}
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <p className="min-w-0 break-words text-[0.8125rem] text-text-2">{t("clinic.earlierPapers.source", { file: p.sourceName })}</p>
                        {canWrite ? (
                          <details>
                          <summary className={buttonClass("secondary", "sm", "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}><Trash2 aria-hidden className="size-4" /> {t("clinic.wordImport.delete")}</summary>
                          <Form action={deleteImportedPaperAction} className="mt-2 max-w-sm space-y-2">
                            <p className="text-[0.8125rem] text-text-2">{t("clinic.earlierPapers.deleteSure")}</p>
                            <input type="hidden" name="$slug" value={s} />
                            <input type="hidden" name="patientId" value={patient.id} />
                            <input type="hidden" name="id" value={p.id} />
                            <SubmitButton variant="danger" size="sm">{t("clinic.earlierPapers.deleteYes")}</SubmitButton>
                          </Form>
                          </details>
                        ) : null}
                      </div>
                    </div>
                  );
                }) : null}
              </>
            ) : (
              <Card><CardBody><p className="text-[0.875rem] text-text-2">{t("clinic.earlierPapers.pick")}</p></CardBody></Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
