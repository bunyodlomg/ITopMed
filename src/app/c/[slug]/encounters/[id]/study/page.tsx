import { CheckCircle2, FileText } from "lucide-react";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { AllergyBanner } from "@/components/clinical";
import { DiagnosticFields } from "@/components/diagnostic-fields";
import { patientName } from "@/components/patients";
import { ReportEditor } from "@/components/report-editor";
import { Form, SubmitButton } from "@/components/ui/form";
import { Alert, ButtonLink, Card, CardBody, CardHeader } from "@/components/ui/primitives";
import { parseTemplateContent } from "@/lib/diagnostic-template";
import { DIAGNOSTIC_KINDS, type DiagnosticKindKey } from "@/lib/diagnostics";
import { requireClinic } from "@/server/auth/guards";
import { listTemplates } from "@/server/clinic/templates";
import { todayStudies } from "@/server/emr/diagnostics";
import { getEncounter } from "@/server/emr/record";
import { requestMeta } from "@/server/http";
import { DomainError } from "@/server/tenancy/provisioning";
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
    if (e instanceof DomainError) notFound();
    throw e;
  });
  const { encounter: e, allergies } = data;
  const s = ctx.tenant.slug;
  const templates = (await listTemplates(ctx, { kind: "DIAGNOSTIC" })).flatMap((x) => {
    const c = parseTemplateContent(x.content);
    return c ? [{ id: x.id, name: x.name, study: c.study, fields: c.fields, body: c.body, conclusion: c.conclusion }] : [];
  });
  const template = templates.find((x) => x.id === sp.template) ?? null;
  const kind = (DIAGNOSTIC_KINDS as readonly string[]).includes(sp.kind ?? "") ? (sp.kind as DiagnosticKindKey) : null;
  const today = await todayStudies(ctx, e.patient.id, meta);
  const open = e.status === "OPEN";
  const year = new Date().getUTCFullYear();
  const back = `/c/${s}/encounters/${e.id}/study`;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-[0.8125rem] font-semibold uppercase tracking-[0.06em] text-text-3">{tdg("studyEyebrow")}</p>
          <h1 className="text-[1.625rem] font-semibold leading-tight tracking-[-0.03em]">{patientName(e.patient)}</h1>
          <p className="mt-1 text-[0.9375rem] text-text-2">
            {t("clinic.desk.age", { age: year - e.patient.birthDate.getUTCFullYear() })} ({e.patient.birthDate.getUTCFullYear()}) · {t(`sex.${e.patient.sex}`)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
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
          <ReportEditor key={template.id} template={template} />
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
                    <FileText aria-hidden className="size-4 shrink-0" /> <span className="min-w-0 truncate">{x.name}</span>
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
  );
}
