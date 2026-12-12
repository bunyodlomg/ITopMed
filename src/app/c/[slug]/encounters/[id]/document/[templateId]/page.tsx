import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { inScript, paperLocale } from "@/lib/uz-script";
import { DocumentText } from "@/components/document-text";
import { Letterhead } from "@/components/letterhead";
import { DeskPrintRefused, PaperStyle } from "@/components/paper";
import { formatBirthDate } from "@/components/patients";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { requireClinic } from "@/server/auth/guards";
import { getLetterhead } from "@/server/clinic/branding";
import { renderDocument, withVisitLines } from "@/server/clinic/templates";
import { documentForVisit } from "@/server/emr/documents";
import { DomainError } from "@/server/errors";
import { requestMeta } from "@/server/http";
import { visitDocumentValues, type Tr } from "@/server/papers/visit-values";

/**
 * Prints one of the clinic's document templates for this visit (A4) on the
 * clinic letterhead, exactly as the blank: nothing printed beyond it. Contains no prices: payments are for the desk and doctor only.
 */
export default async function VisitDocumentPage({ params }: { params: Promise<{ slug: string; id: string; templateId: string }> }) {
  const { slug, id, templateId } = await params;
  const ctx = await requireClinic(slug);
  // Doctors (record access) or the desk (documents.print, once the cashier has settled the bill).
  if (!ctx.permissions.has("emr.read") && !ctx.permissions.has("documents.print")) notFound();
  const t = await getTranslations();
  let d: Awaited<ReturnType<typeof documentForVisit>>;
  try {
    d = await documentForVisit(ctx, id, templateId, await requestMeta());
  } catch (e) {
    if (e instanceof DomainError && e.code.startsWith("errors.deskPrint.")) return <DeskPrintRefused title={t("clinic.deskPrint.title")} message={t(e.code as never)} />;
    if (e instanceof DomainError) notFound();
    throw e;
  }
  const head = await getLetterhead(ctx);
  const e = d.encounter;
  // The words the paper adds itself (sex, specialty, medicine doses) and the names follow the blank's script.
  const pl = paperLocale(await getLocale(), d.template.content);
  const tp = await getTranslations({ locale: pl });
  const text = renderDocument(withVisitLines(d.template.content, { labs: tp("clinic.rx.labsToTake"), next: tp("clinic.rx.nextVisitLine") }), visitDocumentValues(d, tp as unknown as Tr, ctx.tenant.timezone, await formatBirthDate(e.patient.birthDate, e.patient.birthYearOnly), pl));

  return (
    <div className="mx-auto max-w-2xl space-y-4 print:max-w-none">
      <PaperStyle width="a4" />
      <AutoPrint />
      <div className="flex justify-end print:hidden">
        <PrintButton label={t("clinic.rx.printNow")} editable />
      </div>
      <article className="paper space-y-5 rounded-[16px] border border-border bg-surface p-6 text-[0.9375rem] leading-relaxed print:border-0 print:p-0 print:text-[0.875rem]">
        <Letterhead data={head} locationLabel={t("clinic.settings.locationQrLabel")} />
        <h1 className="text-center text-[1.1875rem] font-bold uppercase tracking-[0.04em]">{inScript(pl, d.template.name)}</h1>
        <DocumentText text={text} />
      </article>
    </div>
  );
}
