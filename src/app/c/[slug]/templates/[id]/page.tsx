import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { explain } from "@/server/auth/explain";
import { getTranslations } from "next-intl/server";
import { Form, SelectField, SubmitButton, TextAreaField, TextField } from "@/components/ui/form";
import { Alert, ButtonLink, Card, CardBody, CardHeader, PageHeader, buttonClass } from "@/components/ui/primitives";
import { requireClinic } from "@/server/auth/guards";
import { listServices } from "@/server/clinic/resources";
import { PLACEHOLDERS, getTemplate, mayWriteTemplate, parseNoteContent } from "@/server/clinic/templates";
import { doctorLines } from "@/server/emr/doctor-lines";
import { NOTE_SECTIONS } from "@/server/emr/record";
import { SPECIALTIES } from "@/server/scheduling/specialties";
import { archiveTemplateAction, saveTemplateAction } from "../../../../practice-actions";
import { DIAGNOSTIC_KINDS } from "@/lib/diagnostics";
import { fieldLines, parseTemplateContent } from "@/lib/diagnostic-template";
import { parseSchemeContent } from "@/lib/rx-scheme";
import { TreatmentTemplateEditor } from "@/components/treatment-template-editor";

/** Create (`/templates/new?kind=…`) or edit a template. */
export default async function TemplateEditPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ kind?: string; from?: string }> }) {
  const { slug, id } = await params;
  const ctx = await requireClinic(slug, "clinic.settings.read", "emr.write");
  const t = await getTranslations();
  const isNew = id === "new";
  const { kind: requested, from } = await searchParams;
  // "new?from=…" starts from another template's text; saving makes a template of one's own.
  const source = isNew ? from : id;
  const template = !source
    ? null
    : await getTemplate(ctx, source).catch((e) => {
        explain(slug, e);
        throw e;
      });
  const kind = template?.kind ?? (requested === "NOTE" || requested === "DIAGNOSTIC" || requested === "PRESCRIPTION" ? requested : "DOCUMENT");
  const canWrite = mayWriteTemplate(ctx, kind, isNew ? undefined : template!.createdById);
  if (isNew && !canWrite) notFound();
  const scheme = template && kind === "PRESCRIPTION" ? parseSchemeContent(template.content) : null;
  const study = template && kind === "DIAGNOSTIC" ? parseTemplateContent(template.content) : null;
  const note = template && kind === "NOTE" ? parseNoteContent(template.content) : null;
  const back = `/c/${ctx.tenant.slug}/templates`;
  // The doctor's own medicines, put into the template by one tap.
  const lines = kind === "PRESCRIPTION" && canWrite && ctx.permissions.has("emr.write") ? await doctorLines(ctx) : null;
  const followsDiagnosis = Boolean(scheme?.dxPrimary && template?.name === scheme.dxPrimary.split("\n")[0]!.trim().slice(0, 120));
  const initialName = template ? (isNew && !followsDiagnosis ? t("templates.copyName", { name: template.name }) : template.name) : "";
  const services = ctx.permissions.has("services.read") ? await listServices(ctx) : [];

  /** Whom the template is offered to: specialty and service, after the field given. */
  const belongs = (first: ReactNode) => (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        {first}
        <SelectField
          name="specialty"
          label={t("templates.specialty")}
          defaultValue={template?.specialty ?? ""}
          options={[{ value: "", label: t("templates.allSpecialties") }, ...SPECIALTIES.map((x) => ({ value: x, label: t(`specialties.${x}`) }))]}
        />
        {services.length ? (
          <SelectField
            name="serviceId"
            label={t("templates.service")}
            defaultValue={template?.serviceId ?? ""}
            options={[{ value: "", label: t("templates.anyService") }, ...services.filter((x) => !x.archivedAt || x.id === template?.serviceId).map((x) => ({ value: x.id, label: x.name }))]}
          />
        ) : null}
      </div>
      {services.length ? <p className="-mt-3 text-[0.78125rem] text-text-3">{t("templates.serviceHint")}</p> : null}
    </>
  );

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <PageHeader
        eyebrow={t("templates.title")}
        title={isNew ? t(kind === "NOTE" ? "templates.newNote" : kind === "DIAGNOSTIC" ? "templates.newStudy" : kind === "PRESCRIPTION" ? "templates.newScheme" : "templates.newDocument") : template!.name}
        action={<ButtonLink href={back} variant="secondary">{t("templates.back")}</ButtonLink>}
      />
      {!canWrite ? (
        <Alert tone="neutral">
          <p>{t("templates.readOnly")}</p>
          {mayWriteTemplate(ctx, kind) ? <ButtonLink href={`${back}/new?kind=${kind}&from=${template!.id}`} size="sm" className="mt-3">{t("templates.copy")}</ButtonLink> : null}
        </Alert>
      ) : null}
      <Card>
        <CardBody>
          <Form action={saveTemplateAction}>
            <input type="hidden" name="$slug" value={ctx.tenant.slug} />
            <input type="hidden" name="id" value={isNew ? "" : template!.id} />
            <input type="hidden" name="kind" value={kind} />
            <fieldset disabled={!canWrite} className="space-y-5">
              {kind === "PRESCRIPTION" ? null : belongs(<TextField name="name" label={t("templates.name")} defaultValue={initialName || undefined} required />)}
              {kind === "PRESCRIPTION" ? (
                <TreatmentTemplateEditor
                  slug={ctx.tenant.slug}
                  name={initialName}
                  initial={scheme ?? { items: [] }}
                  mine={lines?.meds}
                  isNew={isNew && !scheme}
                  tabletWord={t("clinic.rx.tabletWord")}
                  more={belongs(null)}
                  moreOpen={Boolean(scheme?.dxSecondary || scheme?.dxComplication || template?.serviceId)}
                />
              ) : kind === "DIAGNOSTIC" ? (
                <>
                  <SelectField name="study" label={t("templates.study")} defaultValue={study?.study ?? "ULTRASOUND"} options={DIAGNOSTIC_KINDS.map((k) => ({ value: k, label: t(`diagnostics.kind.${k}`) }))} />
                  <TextAreaField name="fieldsText" label={t("templates.fields")} hint={t("templates.fieldsHint")} rows={12} defaultValue={study ? fieldLines(study.fields) : ""} placeholder={"fhr | Yurak urishi, 1 daqiqada | marta | 115-160 |\nmovements | Harakati |  |  | me'yorda"} />
                  <TextAreaField name="body" label={t("templates.reportText")} hint={t("templates.reportTextHint")} rows={16} defaultValue={study?.body ?? ""} />
                  <TextAreaField name="conclusion" label={t("templates.defaultConclusion")} rows={3} defaultValue={study?.conclusion ?? ""} optionalLabel={t("common.optional")} />
                  <TextAreaField name="refs" label={t("templates.refs")} hint={t("templates.refsHint")} rows={8} defaultValue={study?.refs ?? ""} optionalLabel={t("common.optional")} />
                </>
              ) : kind === "DOCUMENT" ? (
                <>
                  <TextAreaField name="body" label={t("templates.body")} rows={14} defaultValue={template?.content} />
                  <details className="rounded-[var(--radius-control)] border border-border bg-sunken p-3 text-[0.8125rem]" open={isNew}>
                    <summary className="cursor-pointer font-medium">{t("templates.placeholders")}</summary>
                    <p className="mt-2 text-text-2">{t("templates.placeholdersHint")}</p>
                    <ul className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-2">
                      {PLACEHOLDERS.map((p) => (
                        <li key={p} className="min-w-0">
                          <code className="select-all font-mono text-[0.78125rem]">{`{{${p}}}`}</code> <span className="text-text-2">— {t(`templates.ph.${p.replace(".", "_")}` as never)}</span>
                        </li>
                      ))}
                    </ul>
                  </details>
                </>
              ) : (
                NOTE_SECTIONS.map((s) => <TextAreaField key={s} name={s} label={t(`noteSection.${s}`)} rows={3} defaultValue={note?.[s]} />)
              )}
            </fieldset>
            {canWrite ? (
              // Always in reach: a long treatment is not scrolled through to be saved.
              <div className="sticky bottom-0 z-10 flex justify-end gap-2 border-t border-border bg-surface py-3 max-lg:bottom-14">
                <SubmitButton>{t(kind === "PRESCRIPTION" ? "templates.saveTemplate" : "common.save")}</SubmitButton>
              </div>
            ) : null}
          </Form>
        </CardBody>
      </Card>
      {canWrite && !isNew ? (
        <Card>
          <CardHeader title={t("templates.archiveTitle")} description={t("templates.archiveHint")} />
          <CardBody>
            <Form action={archiveTemplateAction} className="space-y-0">
              <input type="hidden" name="$slug" value={ctx.tenant.slug} />
              <input type="hidden" name="id" value={template!.id} />
              <button className={buttonClass("danger")}>{t("templates.archive")}</button>
            </Form>
          </CardBody>
        </Card>
      ) : null}
    </div>
  );
}
