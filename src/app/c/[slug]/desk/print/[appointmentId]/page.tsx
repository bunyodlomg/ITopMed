import { CheckCircle2, ChevronDown, ClipboardList, FileText, FlaskConical, Pill, ScanLine, Send, XCircle } from "lucide-react";
import { explain } from "@/server/auth/explain";
import { IntentLink as Link } from "@/components/ui/intent-link";
import type { ReactNode } from "react";
import { getFormatter, getTranslations } from "next-intl/server";
import { patientName } from "@/components/patients";
import { Alert, ButtonLink, Card, CardBody, CardHeader, EmptyState, PageHeader, buttonClass } from "@/components/ui/primitives";
import { Form, SubmitButton } from "@/components/ui/form";
import { sendPapersAction } from "@/app/desk-actions";
import { telegramPapersState } from "@/server/papers/send";
import { requireClinic } from "@/server/auth/guards";
import { templatesForVisit, visitPapers } from "@/server/clinic/templates";
import { deskPrintables } from "@/server/emr/documents";

/**
 * The desk's print list for one visit: every paper the patient takes home
 * (clinic documents, prescription, ultrasound / echo / ECG reports). The visit's
 * papers open when the doctor has finished and the cashier has settled the bill
 * (green); finished studies and lab reports open as soon as they are paid, even
 * while the visit goes on. Otherwise the reason is shown in red. No clinical content here.
 */
export default async function DeskPrintPage({ params }: { params: Promise<{ slug: string; appointmentId: string }> }) {
  const { slug, appointmentId } = await params;
  const ctx = await requireClinic(slug, "documents.print");
  const [t, format] = await Promise.all([getTranslations(), getFormatter()]);
  const p = await deskPrintables(ctx, appointmentId).catch((e) => {
    explain(slug, e);
    throw e;
  });
  // The visit doctor's documents only (specialty / service), not every form of the clinic.
  const templates = p.encounterId ? await templatesForVisit(ctx, { doctorProfileId: p.appointment.doctorProfileId, serviceIds: p.appointment.serviceId ? [p.appointment.serviceId] : [] }) : [];
  const summaryTitle = t("clinic.summary.title");
  // The same papers, in the same order, as the doctor's sheet: the visit paper leads.
  const papers = await visitPapers(templates, summaryTitle);
  const base = `/c/${ctx.tenant.slug}`;
  const ok = p.gate === "ok";
  const tg = await telegramPapersState(ctx, p.appointment.patientId);
  // The clinic's visit paper already lists the tests to take and the visit's lab results: their own sheets go under "More".
  const onVisitPaper = Boolean(p.encounterId && papers.visitDoc);
  type Item = { key: string; send?: string; href: string; label: string; icon: ReactNode; main: boolean; /** A finished study or lab report: open once paid, before the visit is finished. */ result?: boolean; /** Its service was taken off the bill and not paid again. */ withheld?: "refunded" | "unpaid" | null };
  const resultsOk = p.resultsGate === "ok";
  const open = (i: Item) => !i.withheld && (i.result ? resultsOk : ok);
  const summary = (main: boolean): Item[] => (p.encounterId ? [{ key: "summary", href: `${base}/encounters/${p.encounterId}/summary`, label: summaryTitle, icon: <FileText aria-hidden className="size-4" />, main }] : []);
  const doc = (tpl: { id: string; name: string }, main: boolean): Item => ({ key: `t-${tpl.id}`, send: `doc:${tpl.id}`, href: `${base}/encounters/${p.encounterId}/document/${tpl.id}?print=1`, label: tpl.name, icon: <FileText aria-hidden className="size-4" />, main });
  // What the doctor did for this patient comes first (the visit paper, the prescription, the referral,
  // the studies and the lab results); the clinic's other blanks (certificates, consents…) under "More".
  const items: Item[] = [
    ...(p.encounterId ? (papers.visitDoc ? [doc(papers.visitDoc, true)] : summary(true)) : []),
    ...(p.encounterId && p.hasPrescription ? [{ key: "rx", send: "rx", href: `${base}/encounters/${p.encounterId}/prescription`, label: t("clinic.deskPrint.prescription"), icon: <Pill aria-hidden className="size-4" />, main: true }] : []),
    ...(p.encounterId && p.hasReferral ? [{ key: "ref", href: `${base}/encounters/${p.encounterId}/lab-referral`, label: t("labRef.title"), icon: <ClipboardList aria-hidden className="size-4" />, main: !onVisitPaper }] : []),
    ...p.diagnostics.map((d) => ({
      key: `d-${d.id}`,
      send: `study:${d.id}`,
      href: `${base}/diagnostics/${d.id}/print`,
      label: `${d.title} · ${format.dateTime(d.performedAt, { timeStyle: "short", timeZone: ctx.tenant.timezone })}`,
      icon: <ScanLine aria-hidden className="size-4" />,
      main: true,
      result: true,
      withheld: d.withheld,
    })),
    ...p.labOrders.map((o) => ({
      key: `l-${o.id}`,
      send: `lab:${o.id}`,
      href: `${base}/lab/${o.id}/print`,
      label: `${t("clinic.deskPrint.labReport")}: ${o.items.map((i) => i.name).join(", ")} · ${o.number}`,
      icon: <FlaskConical aria-hidden className="size-4" />,
      main: !onVisitPaper,
      result: true,
      withheld: o.withheld,
    })),
    ...(p.encounterId ? papers.docs.filter((d) => d.id !== papers.visitDoc?.id).map((d) => doc(d, false)) : []),
    // The built-in summary as on the doctor's sheet: not when the clinic has its own paper for it.
    ...(p.encounterId && papers.visitDoc && papers.showSummary ? summary(false) : []),
  ];
  const mainItems = items.filter((i) => i.main);
  const moreItems = items.filter((i) => !i.main);
  const row = (i: Item) => (
    <li key={i.key} className="flex items-center justify-between gap-3 px-6 py-3">
      <span className="flex min-w-0 items-center gap-2.5 text-[0.875rem] font-medium">
        {i.icon}
        <span className="min-w-0 break-words">
          {i.label}
          {i.withheld ? <span className="block text-[0.8125rem] font-normal text-danger">{t(`errors.deskPrint.${i.withheld}`)}</span> : null}
        </span>
      </span>
      {open(i) ? (
        <Link prefetch={false} href={i.href} target="_blank" className={buttonClass(i.main ? "primary" : "secondary", "sm")}>
          {t("clinic.deskPrint.print")}
        </Link>
      ) : (
        <span className="shrink-0 text-[0.8125rem] text-text-3">{t("clinic.deskPrint.locked")}</span>
      )}
    </li>
  );

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader
        title={t("clinic.deskPrint.listTitle")}
        description={`${patientName(p.appointment.patient)} · ${p.appointment.patient.mrn}`}
        action={<ButtonLink href={`${base}/desk`} variant="secondary">{t("clinic.deskPrint.back")}</ButtonLink>}
      />
      {ok ? (
        <div className="flex items-start gap-3 rounded-[var(--radius-card)] border border-success bg-success-soft px-4 py-3 text-[0.875rem]" role="status">
          <CheckCircle2 aria-hidden className="mt-0.5 size-5 shrink-0 text-success" />
          <p className="font-semibold">{t("clinic.deskPrint.ready")}</p>
        </div>
      ) : (
        <div className="flex items-start gap-3 rounded-[var(--radius-card)] border border-danger bg-danger-soft px-4 py-3 text-[0.875rem]" role="status">
          <XCircle aria-hidden className="mt-0.5 size-5 shrink-0 text-danger" />
          <div>
            <p className="font-semibold">{t("clinic.deskPrint.title")}</p>
            <p className="text-text-2">{t(`errors.deskPrint.${p.gate}` as never)}</p>
            {resultsOk && items.some((i) => i.result && !i.withheld) ? <p className="mt-1 font-medium text-success">{t("clinic.deskPrint.resultsReady")}</p> : null}
          </div>
        </div>
      )}
      <Card>
        <CardHeader title={t("clinic.deskPrint.papers")} description={mainItems.length ? t("clinic.deskPrint.doctorDid") : undefined} />
        {items.length === 0 ? (
          <EmptyState icon={<FileText className="size-6" />} title={t("clinic.deskPrint.nothing")} />
        ) : (
          <>
            {mainItems.length ? <ul className="divide-y divide-border">{mainItems.map(row)}</ul> : null}
            {moreItems.length ? (
              <details className="group border-t border-border">
                <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 px-6 text-[0.875rem] font-semibold text-text-2 hover:text-text [&::-webkit-details-marker]:hidden">
                  <ChevronDown aria-hidden className="size-4 transition-transform group-open:rotate-180" />
                  {t("clinic.deskPrint.more", { count: moreItems.length })}
                </summary>
                <ul className="divide-y divide-border border-t border-border bg-surface-2/40">{moreItems.map(row)}</ul>
              </details>
            ) : null}
          </>
        )}
      </Card>
      {tg.enabled && items.some((i) => i.send) ? (
        <Card>
          <CardHeader title={t("clinic.deskPrint.tgTitle")} description={t("clinic.deskPrint.tgHint")} />
          <CardBody>
            {!ok ? (
              <p className="text-[0.875rem] text-text-2">{t("clinic.deskPrint.tgLocked")}</p>
            ) : !tg.ready ? (
              <Alert tone="accent">{t("clinic.deskPrint.tgNoBot")}</Alert>
            ) : !tg.linked ? (
              <Alert tone="accent">{t("clinic.deskPrint.tgNotLinked")}</Alert>
            ) : (
              <Form action={sendPapersAction} className="space-y-4">
                <input type="hidden" name="$slug" value={ctx.tenant.slug} />
                <input type="hidden" name="appointmentId" value={appointmentId} />
                <fieldset className="space-y-2">
                  <legend className="mb-1 text-[0.875rem] font-medium">{t("clinic.deskPrint.tgWhich")}</legend>
                  {items.filter((i) => i.send && !i.withheld).map((i) => (
                    <label key={i.key} className="flex items-start gap-3 text-[0.875rem]">
                      <input type="checkbox" name="items" value={i.send} defaultChecked={i.main} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]" />
                      <span className="min-w-0 break-words">{i.label}</span>
                    </label>
                  ))}
                </fieldset>
                <fieldset className="flex flex-wrap gap-x-6 gap-y-2">
                  <legend className="mb-1 text-[0.875rem] font-medium">{t("clinic.deskPrint.tgFormat")}</legend>
                  <label className="flex items-center gap-2 text-[0.875rem]">
                    <input type="radio" name="format" value="pdf" defaultChecked className="size-4 accent-[var(--accent)]" />
                    {t("clinic.deskPrint.tgPdf")}
                  </label>
                  <label className="flex items-center gap-2 text-[0.875rem]">
                    <input type="radio" name="format" value="docx" className="size-4 accent-[var(--accent)]" />
                    {t("clinic.deskPrint.tgWord")}
                  </label>
                </fieldset>
                <SubmitButton pendingLabel={t("clinic.deskPrint.tgSending")}>
                  <Send aria-hidden className="size-4" />
                  {t("clinic.deskPrint.tgSend")}
                </SubmitButton>
              </Form>
            )}
          </CardBody>
        </Card>
      ) : null}
      {!p.encounterId && p.gate !== "notFinished" ? <Alert tone="accent">{t("clinic.deskPrint.noRecord")}</Alert> : null}
    </div>
  );
}
