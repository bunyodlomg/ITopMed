import { notFound } from "next/navigation";
import { DomainError } from "@/server/errors";
import { after } from "next/server";
import { explain } from "@/server/auth/explain";
import { paperOptionsOfUser } from "@/server/clinic/paper-options";
import { PaperOptionsBar } from "@/components/paper-options";
import { withoutBareHeadings } from "@/lib/paper-text";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { Letterhead } from "@/components/letterhead";
import { DeskPrintRefused, PaperStyle } from "@/components/paper";
import { formatBirthDate, patientName } from "@/components/patients";
import { toUzCyrillic } from "@/lib/uz-script";
import { AutoPrint, PrintButton } from "@/components/print-button";
import { DIAGNOSTIC_FIELDS, unitKey, type DiagnosticKindKey } from "@/lib/diagnostics";
import type { TemplateField } from "@/lib/diagnostic-template";
import { cellValue, layoutReport } from "@/lib/report-layout";
import { SEGMENTS_KEY, parseSegments } from "@/lib/wall-motion";
import { BullsEyeLegend, BullsEyeSvg } from "@/components/bulls-eye-svg";
import { requireClinic } from "@/server/auth/guards";
import { getLetterhead } from "@/server/clinic/branding";
import { diagnosticForPrint } from "@/server/emr/diagnostics";
import { requestMeta } from "@/server/http";
import { keepPaperForPatient } from "@/server/papers/keep";

/** One diagnostic result (ECG, echo, ultrasound…) as its own A4 document on the clinic letterhead. No prices. */
export default async function DiagnosticPrintPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const ctx = await requireClinic(slug);
  // The doctor (record access) or the desk (documents.print, once the bill is settled).
  if (!ctx.permissions.has("emr.read") && !ctx.permissions.has("documents.print")) notFound();
  const t = await getTranslations();
  let d: Awaited<ReturnType<typeof diagnosticForPrint>>;
  const meta = await requestMeta();
  try {
    d = await diagnosticForPrint(ctx, id, meta);
  } catch (e) {
    if (e instanceof DomainError && e.code.startsWith("errors.deskPrint.")) return <DeskPrintRefused title={t("clinic.deskPrint.title")} message={t(e.code as never)} />;
    explain(slug, e);
    throw e;
  }
  // Printed: the patient's portal copy ("My papers", the QR on the paper), made after the response.
  after(() => keepPaperForPatient(ctx, { kind: "study", resultId: id }, meta));
  const [format, head] = await Promise.all([getFormatter(), getLetterhead(ctx)]);
  const r = d.result;
  // A blank written in Cyrillic (the doctor's own Word forms) gets Cyrillic labels around it, not a mix of scripts.
  const cyrillic = /[Ѐ-ӿ]/.test(`${JSON.stringify(r.templateSnapshot ?? "")}${r.conclusion}`);
  const locale = await getLocale();
  const tp = cyrillic && locale === "uz-Latn" ? await getTranslations({ locale: "uz-Cyrl" }) : t;
  // Names follow the paper's script: a Cyrillic paper (blank or screen) never prints a Latin name.
  const cyr = (cyrillic && locale.startsWith("uz")) || locale === "uz-Cyrl";
  const nm = (x: string) => (cyr ? toUzCyrillic(x) : x);
  const fmt = tp === t ? format : await getFormatter({ locale: "uz-Cyrl" });
  const fields = DIAGNOSTIC_FIELDS[r.kind as DiagnosticKindKey].filter((f) => r.data[f.key] !== undefined);
  const images = r.files.filter((f) => f.mimeType.startsWith("image/"));
  const snap = r.templateSnapshot as { fields: TemplateField[]; body: string } | null;
  // Laid out as the doctor's Word reports: headings, bold organ names, paired measures as a table, values out of range in red.
  // The study doctor's own choices: the whole blank (as the clinic's printed form) and one sheet.
  const { oneSheet, fullBlank } = await paperOptionsOfUser(ctx, d.result.performedById);
  const report = snap ? layoutReport(snap.body, r.data as Record<string, string>, snap.fields, { full: fullBlank }) : null;
  const mine = d.result.performedById === ctx.principal.user.id;
  const arrow = (f: "HIGH" | "LOW" | null | undefined) => (f === "HIGH" ? " ↑" : f === "LOW" ? " ↓" : "");
  // Black ruled cells, as in the doctor's Word table (a light grey line all but disappears on paper).
  const cell = "border border-text px-1.5 py-0.5";
  // An echo blank with the 17-segment map: the marked segments are printed as the map itself.
  const segments = snap?.fields.some((f) => f.key === SEGMENTS_KEY) ? String((r.data as Record<string, unknown>)[SEGMENTS_KEY] ?? "") : "";
  const showMap = parseSegments(segments).size > 0;

  return (
    <div className="mx-auto max-w-2xl space-y-4 print:max-w-none">
      <PaperStyle width="a4" />
      <AutoPrint />
      <div className="flex flex-wrap items-center justify-end gap-2 print:hidden">
        {/* Only the doctor who did the study switches how their papers print. */}
        {mine ? <PaperOptionsBar slug={slug} options={{ fullBlank, oneSheet }} /> : null}
        <PrintButton label={tp("clinic.rx.printNow")} editable />
      </div>
      <article data-one-sheet={oneSheet ? "1" : undefined} className="paper space-y-5 rounded-[16px] border border-border bg-surface p-6 text-[0.9375rem] leading-relaxed print:space-y-2.5 print:border-0 print:p-0 print:text-[0.8125rem] print:leading-[1.38]">
        <Letterhead data={head} locationLabel={tp("clinic.settings.locationQrLabel")} />
        <h1 className="text-center text-[1.1875rem] font-bold uppercase tracking-[0.04em]">{r.title}</h1>
        {r.enteredInErrorAt ? <p className="text-center font-semibold text-danger">{tp("diagnostics.inError")}</p> : null}
        <p>
          <span className="font-semibold">{tp("diagnostics.patient")}:</span> {nm(patientName(d.patient))}, {await formatBirthDate(d.patient.birthDate, d.patient.birthYearOnly)}
          {d.patient.sex !== "UNKNOWN" ? `, ${tp(`sex.${d.patient.sex}`).toLowerCase()}` : ""} · {d.patient.mrn}
          <br />
          <span className="font-semibold">{tp("diagnostics.date")}:</span> {fmt.dateTime(r.performedAt, { dateStyle: "medium", timeStyle: "short", timeZone: ctx.tenant.timezone })}
        </p>
        {report ? (
          <div className="space-y-1 print:space-y-0.5">
            {report.map((b, i) =>
              b.t === "heading" ? (
                <h2 key={i} className="pt-1 text-center text-[1em] font-bold">
                  {b.text}
                </h2>
              ) : b.t === "table" ? (
                <table key={i} className="my-1 w-full border-collapse text-[0.95em]">
                  <tbody>
                    {b.rows.map((row, k) => (
                      <tr key={k}>
                        {row.map((c, m) => [
                          <th key={`l${m}`} scope="row" className={`${cell} text-left font-bold`}>
                            {c.label}
                          </th>,
                          <td key={`v${m}`} className={c.flag ? `${cell} font-bold text-danger` : `${cell} font-semibold`}>
                            {cellValue(c)}
                          </td>,
                          <td key={`n${m}`} className={cell}>
                            {c.norm}
                          </td>,
                        ])}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p key={i} className="min-h-[1em]">
                  {b.parts.map((p, j) =>
                    p.flag ? (
                      <strong key={j} className="text-danger">
                        {p.text}
                        {arrow(p.flag)}
                      </strong>
                    ) : p.bold ? (
                      <strong key={j}>{p.text}</strong>
                    ) : p.key ? (
                      <span key={j} className="font-semibold">
                        {p.text}
                      </span>
                    ) : (
                      <span key={j}>{p.text}</span>
                    ),
                  )}
                </p>
              ),
            )}
          </div>
        ) : fields.length ? (
          <table className="w-full border-collapse text-[0.875rem]">
            <tbody>
              {fields.map((f) => (
                <tr key={f.key} className="border-b border-border">
                  <th scope="row" className="py-1.5 pr-3 text-left font-medium">{tp(`diagnostics.field.${f.key}` as never)}</th>
                  <td className="py-1.5">
                    {String(r.data[f.key])}
                    {f.type === "number" && f.unit ? ` ${tp(`diagnostics.unit.${unitKey(f.unit)}` as never)}` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {showMap ? (
          <div className="flex items-center gap-4 print:break-inside-avoid">
            <BullsEyeSvg
              value={segments}
              className="size-[9rem] shrink-0 print:size-[7.5rem]"
              text={{
                title: tp("wallMotion.title"),
                short: (sc) => tp(`wallMotion.short.${sc}` as never),
                segment: (seg, sc) => tp("wallMotion.segmentAria", { n: seg, name: tp(`wallMotion.seg.${seg}` as never), state: tp(`wallMotion.score.${sc}` as never) }),
              }}
            />
            <div className="min-w-0 space-y-1">
              <p className="font-semibold">{tp("wallMotion.title")}</p>
              <BullsEyeLegend value={segments} score={(sc) => tp(`wallMotion.score.${sc}` as never)} wmsiLabel={(v) => tp("wallMotion.wmsi", { value: v })} />
            </div>
          </div>
        ) : null}
        <div>
          <p className="font-semibold">{tp("diagnostics.conclusion")}:</p>
          <p className="whitespace-pre-wrap">{withoutBareHeadings(r.conclusion)}</p>
        </div>
        {images.length ? (
          <div className="grid grid-cols-2 gap-3">
            {images.map((f) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={f.id} src={`/c/${slug}/diagnostics/files/${f.id}`} alt={tp("diagnostics.image")} className="w-full rounded-[8px] border border-border" />
            ))}
          </div>
        ) : null}
        {/* Signed as on the doctor's Word blanks: "Врач:", room for the signature, the name on the right. */}
        <p className="flex flex-wrap items-end gap-x-3 gap-y-1 pt-6 print:break-inside-avoid print:pt-5">
          <span className="font-bold">{tp("diagnostics.doctorSign")}:</span>
          <span aria-hidden className="min-w-[8rem] flex-1 border-b border-text" />
          <span className="font-bold">{nm(d.authorName)}</span>
        </p>
      </article>
    </div>
  );
}
