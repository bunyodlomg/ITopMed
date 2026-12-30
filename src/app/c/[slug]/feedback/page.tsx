import { MessageSquareHeart } from "lucide-react";
import { IntentLink as Link } from "@/components/ui/intent-link";
import { getFormatter, getTranslations } from "next-intl/server";
import { patientName } from "@/components/patients";
import { Form, SelectField, SubmitButton, TextAreaField, TextField } from "@/components/ui/form";
import { Badge, Card, CardBody, CardHeader, EmptyState, PageHeader, Stat } from "@/components/ui/primitives";
import { explainCode } from "@/server/auth/explain";
import { requireClinic } from "@/server/auth/guards";
import { mrnOf } from "@/server/patients/patients";
import { listFeedback } from "@/server/patients/feedback";
import { feedbackAction } from "../../../inpatient-actions";

/** Patients' opinions and complaints: written down at the desk, answered by the management. */
export default async function FeedbackPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ patient?: string }> }) {
  const { slug } = await params;
  const ctx = await requireClinic(slug);
  if (!ctx.permissions.has("queue.manage") && !ctx.permissions.has("appointments.manage") && !ctx.permissions.has("clinic.settings.read")) explainCode(ctx.tenant.slug, "errors.noPermission", "queue.manage");
  const [t, format, sp, list] = await Promise.all([getTranslations(), getFormatter(), searchParams, listFeedback(ctx)]);
  const mrn = await mrnOf(ctx, sp.patient);
  type Row = (typeof list.open)[number];
  const row = (f: Row) => (
    <li key={f.id} className="space-y-3 px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Badge tone={f.rating >= 4 ? "success" : f.rating === 3 ? "warning" : "danger"}>{t("feedback.ratingOf", { rating: f.rating })}</Badge>
        <span className="min-w-0 break-words text-[0.875rem] font-medium">
          {f.patient ? <Link href={`/c/${ctx.tenant.slug}/patients/${f.patient.id}`} className="hover:text-accent">{patientName(f.patient)}</Link> : t("feedback.anonymous")}
        </span>
        <span className="text-[0.78125rem] text-text-3">{[f.patient?.phone, format.dateTime(f.createdAt, { dateStyle: "medium", timeZone: ctx.tenant.timezone })].filter(Boolean).join(" · ")}</span>
      </div>
      {f.text ? <p className="whitespace-pre-wrap break-words text-[0.875rem]">{f.text}</p> : null}
      {f.answer ? <p className="whitespace-pre-wrap break-words text-[0.875rem] text-text-2">{t("feedback.answer")}: {f.answer}</p> : null}
      {!f.closedAt && list.canClose ? (
        <Form action={feedbackAction} className="space-y-3">
          <input type="hidden" name="$slug" value={ctx.tenant.slug} />
          <input type="hidden" name="op" value="close" />
          <input type="hidden" name="id" value={f.id} />
          <TextAreaField name="answer" label={t("feedback.whatDone")} rows={2} />
          <SubmitButton size="sm">{t("feedback.close")}</SubmitButton>
        </Form>
      ) : null}
    </li>
  );
  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <PageHeader title={t("feedback.title")} description={t("feedback.subtitle")} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Stat label={t("feedback.average")} value={list.average ? format.number(list.average, { maximumFractionDigits: 1 }) : "—"} hint={t("feedback.averageHint", { count: list.count })} />
        <Stat label={t("feedback.openCount")} value={list.open.length} />
      </div>
      <Card>
        <CardHeader title={t("feedback.newTitle")} />
        <CardBody>
          <Form action={feedbackAction}>
            <input type="hidden" name="$slug" value={ctx.tenant.slug} />
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField name="rating" label={t("feedback.rating")} defaultValue="5" options={[5, 4, 3, 2, 1].map((n) => ({ value: String(n), label: t(`feedback.r${n}` as never) }))} />
              <TextField name="mrn" label={t("inpatient.mrn")} hint={t("feedback.mrnHint")} defaultValue={mrn} autoComplete="off" optionalLabel={t("common.optional")} />
            </div>
            <TextAreaField name="text" label={t("feedback.text")} rows={3} />
            <SubmitButton>{t("feedback.save")}</SubmitButton>
          </Form>
        </CardBody>
      </Card>
      <Card>
        <CardHeader title={t("feedback.openTitle")} />
        {list.open.length ? <ul className="divide-y divide-border border-t border-border">{list.open.map(row)}</ul> : <EmptyState icon={<MessageSquareHeart className="size-6" />} title={t("feedback.noneOpen")} />}
      </Card>
      {list.closed.length ? (
        <Card>
          <CardHeader title={t("feedback.closedTitle")} />
          <ul className="divide-y divide-border border-t border-border">{list.closed.map(row)}</ul>
        </Card>
      ) : null}
    </div>
  );
}
