import { notFound } from "next/navigation";
import { DomainError } from "@/server/errors";
import { after } from "next/server";
import { explain } from "@/server/auth/explain";
import { getLocale, getTranslations } from "next-intl/server";
import { inScript, paperLocale } from "@/lib/uz-script";
import { shortVitalRows, vitalRows } from "@/lib/vital-norms";
import { DocumentText } from "@/components/document-text";
import { PaperHead, PaperWatermark } from "@/components/letterhead";
import { DeskPrintRefused, PaperStyle } from "@/components/paper";
import { formatBirthDate } from "@/components/patients";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { LabsToTake, NextVisitBlock, PaperFoot, ShortPaperFoot } from "@/components/visit-paper-parts";
import { VitalsPanel } from "@/components/vitals-panel";
import { LabResultsPanel } from "@/components/lab-results-panel";
import { PaperOptionsBar } from "@/components/paper-options";
import { getMyDoctorProfileId } from "@/server/clinic/doctors";
import { requireClinic } from "@/server/auth/guards";
import { getLetterhead, portalPapersQr } from "@/server/clinic/branding";
import { renderDocument, visitPaperParts, visitPaperScore } from "@/server/clinic/templates";
import { documentForVisit } from "@/server/emr/documents";
import { env } from "@/server/env";
import { requestMeta } from "@/server/http";
import { keepPaperForPatient } from "@/server/papers/keep";
import { doctorContact, labNames, latestVitals, nextVisitView, patientPart, visitDocumentValues, type Tr } from "@/server/papers/visit-values";

/**
 * Prints one of the clinic's document templates for this visit (A4) on the clinic letterhead,
 * the logo faint behind the text. A visit paper (the doctor's "Кардиолог кўруви" blank) sets the
 * patient and the recommendations large, today's measurements as a small coloured table on the right
 * edge, and at the bottom of the sheet, small: the tests to take, the next visit, the doctor's line to
 * sign, QR codes (the patient's papers, the clinic's Telegram channel) and the doctor's phone and
 * Telegram in the corner. A doctor may choose the short paper: the patient beside blood pressure, pulse
 * and saturation, then straight the diagnosis and the recommendations. Contains no prices.
 */
export default async function VisitDocumentPage({ params }: { params: Promise<{ slug: string; id: string; templateId: string }> }) {
  const { slug, id, templateId } = await params;
  const ctx = await requireClinic(slug);
  // Doctors (record access) or the desk (documents.print, once the cashier has settled the bill).
  if (!ctx.permissions.has("emr.read") && !ctx.permissions.has("documents.print")) notFound();
  const t = await getTranslations();
  let d: Awaited<ReturnType<typeof documentForVisit>>;
  const meta = await requestMeta();
  try {
    d = await documentForVisit(ctx, id, templateId, meta);
  } catch (e) {
    if (e instanceof DomainError && e.code.startsWith("errors.deskPrint.")) return <DeskPrintRefused title={t("clinic.deskPrint.title")} message={t(e.code as never)} />;
    explain(slug, e);
    throw e;
  }
  // Printed: the patient's portal copy ("My papers", the QR on the paper), made after the response.
  after(() => keepPaperForPatient(ctx, { kind: "document", encounterId: id, templateId }, meta));
  const head = await getLetterhead(ctx);
  const e = d.encounter;
  const tz = ctx.tenant.timezone;
  // The words the paper adds itself (sex, specialty, medicine doses) and the names follow the blank's script.
  const pl = paperLocale(await getLocale(), d.template.content);
  const tp = (await getTranslations({ locale: pl })) as unknown as Tr;
  const visitPaper = visitPaperScore(d.template.content) >= 4;
  const short = d.short;
  const allRows = visitPaper ? vitalRows(latestVitals(e.vitals), e.patient.sex) : [];
  const rows = short ? shortVitalRows(allRows) : allRows;
  const next = visitPaper ? nextVisitView(d, tp, tz) : null;
  const layout = { vitalsTable: rows.length > 0, nextBlock: next !== null, short };
  const parts = visitPaperParts(d.template.content);
  const values = visitDocumentValues(d, tp, tz, await formatBirthDate(e.patient.birthDate, e.patient.birthYearOnly), pl, layout);
  const text = renderDocument(parts.body, values);
  const [patient, rest] = short ? patientPart(text) : ["", ""];
  const contact = doctorContact(d.doctor, pl);
  // The signature line itself is drawn by the foot.
  const sign = parts.sign ? renderDocument(parts.sign, values).replace(/[\s_]+$/, "") : null;
  const papers = visitPaper ? await portalPapersQr(ctx, env().APP_URL) : null;
  const channel = visitPaper && head.channelUrl && head.channelQr ? { url: head.channelUrl, qr: head.channelQr } : null;
  // The visit's own doctor switches their paper choices right here (kept for next time).
  const mine = e.doctorProfileId !== null && ctx.permissions.has("emr.write") && (await getMyDoctorProfileId(ctx)) === e.doctorProfileId;

  return (
    <div className="mx-auto max-w-2xl space-y-4 print:max-w-none">
      <PaperStyle width="a4" />
      <AutoPrint />
      <div className="flex flex-wrap items-center justify-end gap-2 print:hidden">
        {mine ? <PaperOptionsBar slug={ctx.tenant.slug} options={visitPaper ? { short, ...(short ? {} : { labs: d.labsOnPaper }), oneSheet: d.oneSheet } : { oneSheet: d.oneSheet }} /> : null}
        <PrintButton label={t("clinic.rx.printNow")} editable />
      </div>
      {/* Printed, the visit paper is as tall as the sheet, so that its foot stands at the very bottom. */}
      {visitPaper ? <style>{"@media print { article.paper[data-visit-paper] { display: flex; flex-direction: column; min-height: calc(268mm / var(--fit, 1)); } }"}</style> : null}
      <article data-one-sheet={d.oneSheet ? "1" : undefined} data-visit-paper={visitPaper ? "1" : undefined} className={`paper relative isolate overflow-hidden rounded-[16px] border border-border bg-surface p-6 print:overflow-visible print:border-0 print:p-0 ${visitPaper ? "space-y-4 text-[1rem] leading-normal print:space-y-3 print:text-[1rem]" : "space-y-5 text-[0.9375rem] leading-relaxed print:text-[0.875rem]"}`}>
        <PaperWatermark logo={head.logo} />
        <PaperHead data={head} locationLabel={t("clinic.settings.locationQrLabel")} />
        <h1 className="text-center text-[1.1875rem] font-bold uppercase tracking-[0.04em]">{inScript(pl, d.template.name)}</h1>
        {short ? (
          <div>
            <div className="mb-3 grid items-start gap-x-4 gap-y-2 sm:grid-cols-[1fr_auto] print:grid-cols-[1fr_auto]">
              <DocumentText text={patient} lead />
              <VitalsPanel rows={rows} t={tp} decimal={tp("clinic.paperVitals.decimal")} legend={false} className="sm:w-60 print:w-60" />
            </div>
            <DocumentText text={rest} lead="rest" />
          </div>
        ) : (
        <div className="flow-root">
          {/* The right column: today's measurements, then the visit's lab results - beside the text, before the signature. */}
          {rows.length ? <VitalsPanel rows={rows} t={tp} decimal={tp("clinic.paperVitals.decimal")} className="mb-2 w-full sm:float-right sm:ml-4 sm:w-[31.5%] print:float-right print:ml-4 print:w-[31.5%]" /> : null}
          {visitPaper && d.labResults.length ? (
            <div className="mb-2 w-full sm:float-right sm:clear-right sm:ml-4 sm:w-[47%] print:float-right print:clear-right print:ml-4 print:w-[47%]">
              <LabResultsPanel rows={d.labResults} t={tp} decimal={tp("clinic.paperVitals.decimal")} />
            </div>
          ) : null}
          <DocumentText text={text} lead={visitPaper} />
        </div>
        )}
        {visitPaper ? (
          <div className="mt-auto space-y-2">
            <LabsToTake labs={labNames(d, tp)} t={tp} />
            {next ? <NextVisitBlock next={next} t={tp} /> : null}
            {short && contact ? (
              <ShortPaperFoot contact={contact} ink={head.ink} papers={papers} channel={channel} t={tp} />
            ) : (
              <PaperFoot sign={sign} contact={contact} ink={head.ink} papers={papers} channel={channel} t={tp} />
            )}
          </div>
        ) : null}
      </article>
    </div>
  );
}
