import { Activity, CheckCircle2, FileText } from "lucide-react";
import { explain } from "@/server/auth/explain";
import { PaperOptionsBar } from "@/components/paper-options";
import { myPaperOptions } from "@/server/clinic/paper-options";
import { HistoryButton, HistoryDock } from "@/components/history-dock";
import { StudiesList } from "@/components/patient-history";
import { printOnlyAtDesk } from "@/server/clinic/policy";
import { patientTimeline } from "@/server/emr/timeline";
import { CatalogName } from "@/components/catalog-name";
import { getFormatter, getTranslations } from "next-intl/server";
import { AllergyBanner } from "@/components/clinical";
import { DiagnosticFields } from "@/components/diagnostic-fields";
import { patientName } from "@/components/patients";
import { ReportEditor } from "@/components/report-editor";
import { Form, SubmitButton } from "@/components/ui/form";
import { Alert, ButtonLink, Card, CardBody, CardHeader, buttonClass } from "@/components/ui/primitives";
import { ageInYears, parseTemplateContent } from "@/lib/diagnostic-template";
import { bodySurfaceArea } from "@/lib/calculators";
import { DIAGNOSTIC_KINDS, type DiagnosticKindKey } from "@/lib/diagnostics";
import { requireClinic } from "@/server/auth/guards";
import { listTemplates } from "@/server/clinic/templates";
import { studyLines } from "@/server/emr/doctor-lines";
import { todayStudies } from "@/server/emr/diagnostics";
import { getEncounter } from "@/server/emr/record";
import { requestMeta } from "@/server/http";
import { diagnosticAction } from "../../../../../care-actions";

/**
 * One paid study, opened from the doctor's queue: the patient in one line and
 * the clinic's own blank on paper, already filled with its usual wording — the
 * doctor types the numbers into the sentence, writes the conclusion and presses
 * "Ready" (the result is ready to print at the desk) — back to the queue.
 */
export default async function StudyPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ template?: string; kind?: string }> }) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const ctx = await requireClinic(slug, "emr.write");
  const [t, tdg, format] = await Promise.all([getTranslations(), getTranslations("diagnostics"), getFormatter()]);
  const meta = await requestMeta();
  const data = await getEncounter(ctx, id, meta).catch((e) => {
    explain(slug, e);
    throw e;
  });
  const { encounter: e, allergies } = data;
  const s = ctx.tenant.slug;
  const templates = (await listTemplates(ctx, { kind: "DIAGNOSTIC" })).flatMap((x) => {
    const c = parseTemplateContent(x.content);
    return c ? [{ id: x.id, name: x.name, study: c.study, fields: c.fields, body: c.body, conclusion: c.conclusion, refs: c.refs }] : [];
  });
  const template = templates.find((x) => x.id === sp.template) ?? null;
  const kind = (DIAGNOSTIC_KINDS as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as DiagnosticKindKey) : null;
  const today = await todayStudies(ctx, e.patient.id, meta);
  const open = e.status === "OPEN";
  const year = new Date().getUTCFullYear();
  const back = `/c/${s}/encounters/${e.id}/study`;
  const learned = template ? await studyLines(ctx, template) : null;
  // This patient's earlier results of the same study (same clinic blank, else the same kind), to
  // compare while writing today's - the echo doctor sees last time's EF, chamber sizes and conclusion.
  const [past, deskOnly, th] = await Promise.all([patientTimeline(ctx, e.patient.id, meta), printOnlyAtDesk(ctx), getTranslations("history")]);
  const studyKind = template?.study ?? kind;
  const sameBlank = template ? past.studies.filter((x) => x.group === `t:${template.name}`) : kind ? past.studies.filter((x) => x.group === `k:${kind}`) : [];
  const related = sameBlank.length ? sameBlank : studyKind ? past.studies.filter((x) => x.kind === studyKind) : past.studies;
  const canPrint = !deskOnly || ctx.permissions.has("documents.print");
  // The clinic's norms for a child's age; pulse and body surface area measured today fill the echo blank.
  const ageYears = ageInYears(e.patient.birthDate);
  const latest = (kind: string) => e.vitals.find((v) => v.kind === kind);
  const prefill: Record<string, string> = {};
  const hr = latest("HEART_RATE");
  if (hr) prefill.hr = String(Math.round(Number(hr.value)));
  const bsa = bodySurfaceArea({ weightKg: latest("WEIGHT") ? Number(latest("WEIGHT")!.value) : undefined, heightCm: latest("HEIGHT") ? Number(latest("HEIGHT")!.value) : undefined });
  if (bsa.ok) prefill.bsa = String(bsa.value.bsa).replace(".", ",");
  const paperOptions = await myPaperOptions(ctx);

  return (
    <div className={related.length ? "mx-auto w-full max-w-4xl xl:grid xl:max-w-[88rem] xl:grid-cols-[minmax(0,1fr)_25rem] xl:items-start xl:gap-6" : "mx-auto w-full max-w-4xl"}>
    <div className="min-w-0 space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[0.8125rem] font-semibold uppercase tracking-[0.06em] text-text-3">{tdg("studyEyebrow")}</p>
          <h1 className="text-[1.625rem] font-semibold leading-tight tracking-[-0.03em]">{patientName(e.patient)}</h1>
          <p className="mt-1 text-[0.9375rem] text-text-2">
            {t("clinic.desk.age", { age: year - e.patient.birthDate.getUTCFullYear() })} ({e.patient.birthDate.getUTCFullYear()}) · {t(`sex.${e.patient.sex}`)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {related.length ? (
            <HistoryButton className={buttonClass("primary", "sm", "xl:hidden")}>
              <Activity aria-hidden className="size-4" /> {th("previousOfKind")} ({related.length})
            </HistoryButton>
          ) : null}
          <ButtonLink href={`/c/${s}/my-queue`} variant="secondary" size="sm">{tdg("backToQueue")}</ButtonLink>
          <ButtonLink href={`/c/${s}/encounters/${e.id}`} variant="ghost" size="sm">{tdg("openVisit")}</ButtonLink>
        </div>
      </header>
      <AllergyBanner allergies={allergies} />
      {today.results.length ? (
        <Card>
          <CardBody className="py-4 sm:py-4">
            <ul className="space-y-2">
              {today.results.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-[0.875rem]">
                  <span className="flex items-center gap-2">
                    <CheckCircle2 aria-hidden className="size-4 text-success" />
                    <span className={r.enteredInErrorAt ? "line-through text-text-3" : "font-medium"}>{r.title}</span>
                    <span className="text-text-3">{format.dateTime(r.performedAt, { timeStyle: "short", timeZone: ctx.tenant.timezone })}</span>
                  </span>
                  {!r.enteredInErrorAt ? <ButtonLink href={`/c/${s}/diagnostics/${r.id}/print`} variant="ghost" size="sm">{tdg("print")}</ButtonLink> : null}
                </li>
              ))}
            </ul>
          </CardBody>
        </Card>
      ) : null}
      {!open ? (
        <Alert tone="neutral">{t("clinic.visit.closed")}</Alert>
      ) : template ? (
        <Form action={diagnosticAction} className="space-y-4">
          <input type="hidden" name="$slug" value={s} />
          <input type="hidden" name="$back" value={back} />
          <input type="hidden" name="$next" value={`/c/${s}/my-queue?ready=1`} />
          <input type="hidden" name="patientId" value={e.patient.id} />
          <input type="hidden" name="encounterId" value={e.id} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            {paperOptions.own ? <PaperOptionsBar slug={s} options={{ autoConclusion: paperOptions.autoConclusion, fullBlank: paperOptions.fullBlank, oneSheet: paperOptions.oneSheet }} /> : <span />}
            {/* The blank itself (its lines, measures and norms) is the clinic's: edited by whoever may manage its settings. */}
            {ctx.permissions.has("clinic.settings.manage") ? (
              <ButtonLink href={`/c/${s}/templates/${template.id}`} variant="ghost" size="sm">
                {tdg("editBlank")}
              </ButtonLink>
            ) : null}
          </div>
          <ReportEditor key={template.id} template={template} ageYears={ageYears} sex={e.patient.sex} prefill={prefill} learned={learned ?? undefined} autoConclusion={paperOptions.autoConclusion} />
          <SubmitButton full>{tdg("ready")}</SubmitButton>
        </Form>
      ) : kind ? (
        <Card>
          <CardHeader title={tdg(`kind.${kind}`)} description={tdg("studyHint")} />
          <CardBody>
            <Form action={diagnosticAction}>
              <input type="hidden" name="$slug" value={s} />
              <input type="hidden" name="$back" value={back} />
              <input type="hidden" name="$next" value={`/c/${s}/my-queue?ready=1`} />
              <input type="hidden" name="patientId" value={e.patient.id} />
              <input type="hidden" name="encounterId" value={e.id} />
              <DiagnosticFields templates={[]} initialKind={kind} />
              <SubmitButton full>{tdg("ready")}</SubmitButton>
            </Form>
          </CardBody>
        </Card>
      ) : (
        // Which blank? The clinic's own forms, one button each (the built-in study fields last).
        <Card>
          <CardHeader title={tdg("chooseBlank")} />
          <CardBody className="space-y-4">
            {templates.length ? (
              <div className="grid gap-2 sm:grid-cols-2">
                {templates.map((x) => (
                  <ButtonLink key={x.id} href={`${back}?template=${x.id}`} variant="secondary" className="justify-start text-left">
                    <FileText aria-hidden className="size-4 shrink-0" /> <span className="min-w-0 truncate"><CatalogName name={x.name} /></span>
                  </ButtonLink>
                ))}
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2 border-t border-border pt-4">
              {DIAGNOSTIC_KINDS.map((k) => (
                <ButtonLink key={k} href={`${back}?kind=${k}`} variant="ghost" size="sm">
                  {tdg(`kind.${k}`)}
                </ButtonLink>
              ))}
            </div>
          </CardBody>
        </Card>
      )}
    </div>
    {related.length ? (
      <HistoryDock label={th("previousOfKind")} closeLabel={t("common.close")}>
        <section className="space-y-3 rounded-[18px] bg-surface px-4 py-3 shadow-card">
          <h2 className="flex items-center gap-2 text-[0.8125rem] font-semibold uppercase tracking-[0.04em] text-text-2">
            <Activity aria-hidden className="size-4 text-accent" /> {th("previousOfKind")}
          </h2>
          <StudiesList studies={related} slug={s} canPrint={canPrint} timeZone={ctx.tenant.timezone} />
        </section>
      </HistoryDock>
    ) : null}
    </div>
  );
}
