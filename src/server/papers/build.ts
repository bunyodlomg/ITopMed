import "server-only";
import { createTranslator } from "use-intl/core";
import { DIAGNOSTIC_FIELDS, unitKey, type DiagnosticKindKey } from "@/lib/diagnostics";
import type { TemplateField } from "@/lib/diagnostic-template";
import { cellValue, layoutReport } from "@/lib/report-layout";
import { DEFAULT_LOCALE, isLocale, type Locale } from "@/i18n/config";
import { paperLocale } from "@/lib/uz-script";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { getLetterhead } from "../clinic/branding";
import { inClinic } from "../clinic/context";
import { paperOptionsOfUser } from "../clinic/paper-options";
import { renderDocument, visitPaperScore, visitPaperParts } from "../clinic/templates";
import { shortVitalRows, vitalRows } from "@/lib/vital-norms";
import { labNorm } from "@/lib/lab-norm";
import { diagnosticForPrint } from "../emr/diagnostics";
import { documentForVisit, prescriptionForPrint } from "../emr/documents";
import { labOrderForPrint } from "../lab/lab";
import { imageFromDataUrl, sniffImage, type Paper, type PaperBlock, type PaperKind } from "./paper";
import { birthText, dmy, fullName, hm, intakeSchedule, labNames, latestVitals, nextVisitText, nextVisitView, doctorContact, patientPart, prescriptionLines, visitDocumentValues, type Tr } from "./visit-values";

/**
 * Builds a patient's paper (the same content as the print pages) for a PDF or
 * Word file. Every builder goes through the print services, so the same access
 * rules apply (desk rules: the visit finished today and the bill settled) and
 * the hand-over is audited ("…sent_telegram"). Texts are in the patient's
 * language when known, else the clinic's.
 */

export type PaperRef =
  | { kind: "document"; encounterId: string; templateId: string }
  | { kind: "prescription"; encounterId: string }
  | { kind: "lab"; orderId: string }
  | { kind: "study"; resultId: string };

/** A device file attached to a study (an ECG machine's own PDF): sent as it is, next to the report. */
export interface PaperAttachment {
  bytes: Uint8Array;
  mime: "application/pdf";
}

export async function paperTranslator(locale: string | null | undefined, fallback: string): Promise<{ t: Tr; locale: Locale }> {
  const l: Locale = isLocale(locale) ? locale : isLocale(fallback) ? fallback : DEFAULT_LOCALE;
  const messages = (await import(`../../../messages/${l}.json`)).default;
  const tr = createTranslator({ locale: l, messages });
  return { t: tr as unknown as Tr, locale: l };
}

async function head(ctx: ClinicContext): Promise<Paper["head"]> {
  const h = await getLetterhead(ctx);
  const logo = imageFromDataUrl(h.logo);
  const wordmark = h.wordmark && logo !== null;
  return { name: h.legalName ?? (wordmark ? null : h.name), lines: [h.address, h.phone, h.license].filter((x): x is string => Boolean(x)), logo, wordmark, ink: h.ink };
}

const strip = (n: string) => n.replace(/\.0+$/, "");

export async function buildPaper(ctx: ClinicContext, ref: PaperRef, t: Tr, meta: RequestMeta, locale: string = DEFAULT_LOCALE, how: "telegram" | "portal" = "telegram"): Promise<{ paper: Paper; attachments: PaperAttachment[]; day: Date }> {
  const tz = ctx.tenant.timezone;
  const via = { via: how };
  const letterhead = await head(ctx);
  const mk = (kind: PaperKind, title: string, blocks: PaperBlock[], footer?: string): Paper => ({ kind, title, head: letterhead, blocks, ...(footer ? { footer } : {}) });

  if (ref.kind === "document") {
    const d = await documentForVisit(ctx, ref.encounterId, ref.templateId, meta, via);
    const e = d.encounter;
    // The blank's Uzbek script decides (a Cyrillic blank stays Cyrillic for a Latin-reading patient too).
    const pl = paperLocale(locale, d.template.content);
    const tp = pl === locale ? t : (await paperTranslator(pl, pl)).t;
    // A visit paper: today's measurements as a table and the next visit in a block, as on the printed page.
    const visitPaper = visitPaperScore(d.template.content) >= 4;
    const allRows = visitPaper ? vitalRows(latestVitals(e.vitals), e.patient.sex) : [];
    const rows = d.short ? shortVitalRows(allRows) : allRows;
    const next = visitPaper ? nextVisitView(d, tp, tz) : null;
    const layout = { vitalsTable: rows.length > 0, nextBlock: next !== null, short: d.short };
    const parts = visitPaperParts(d.template.content);
    const values = visitDocumentValues(d, tp, tz, birthText(e.patient.birthDate, e.patient.birthYearOnly), pl, layout);
    // The short paper: the patient, the measurements, then the rest.
    const whole = renderDocument(parts.body, values);
    const [patient, text] = d.short ? patientPart(whole) : ["", whole];
    // "!! name" lines (lab tests to take) stand out, as on the printed page.
    const blocks: PaperBlock[] = [];
    if (patient) blocks.push({ t: "text", text: patient, lead: true });
    if (rows.length) {
      const dec = (v: string) => (tp("clinic.paperVitals.decimal") === "," ? v.replace(/\./g, ",") : v);
      const unit = (u: string) => (!u ? "" : u === "bmi" ? tp("vitalNorm.unit.bmi") : u === "SYSTOLIC_BP" ? tp("vitalShort.bpUnit") : tp(`vitalUnit.${u}`));
      blocks.push({
        t: "table",
        compact: true,
        head: [tp("vitalShort.param"), tp("vitalNorm.col.value"), tp("vitalNorm.col.norm"), tp("vitalNorm.col.status")],
        rows: rows.map((r) => ({
          cells: [tp(`vitalShort.row.${r.key}`), r.value ? `${dec(r.value)} ${unit(r.unit)}`.trim() : "", r.norm === "rhythm" ? tp("vitalShort.level.regular") : r.norm ? tp(`vitalNorm.norm.${r.norm}`) : "—", r.level ? tp(`vitalShort.level.${r.level}`) : ""],
          strong: r.tone !== null && r.tone !== "normal",
        })),
      });
    }
    let buf: string[] = [];
    let marks: string[] = [];
    const flush = () => {
      if (buf.length) blocks.push({ t: "text", text: buf.join("\n"), lead: visitPaper });
      if (marks.length) blocks.push({ t: "highlight", lines: marks });
      buf = [];
      marks = [];
    };
    for (const line of text.split("\n")) {
      const m = /^!!\s*(.+)$/.exec(line);
      if (m) {
        if (buf.length) flush();
        marks.push(m[1]!);
      } else {
        if (marks.length) flush();
        buf.push(line);
      }
    }
    flush();
    // The visit's lab results, on the paper itself (as on the printed page); a value out of range is marked.
    if (visitPaper && d.labResults.length) {
      const dec = (v: string) => (tp("clinic.paperVitals.decimal") === "," ? v.replace(/\./g, ",") : v);
      blocks.push({
        t: "table",
        head: [tp("clinic.paperLabs.analyte"), tp("clinic.paperLabs.value"), tp("clinic.paperLabs.norm"), ""],
        rows: d.labResults.map((r) => ({
          cells: [`${r.test === r.analyte ? r.analyte : `${r.test}: ${r.analyte}`}`, `${r.flag === "HIGH" ? "↑ " : r.flag === "LOW" ? "↓ " : ""}${dec(r.value)} ${r.unit}`.trim(), labNorm(r, dec), r.flag === "HIGH" ? tp("clinic.paperLabs.high") : r.flag === "LOW" ? tp("clinic.paperLabs.low") : ""],
          strong: r.flag !== "NORMAL",
        })),
      });
    }
    const toTake = visitPaper ? labNames(d, tp) : [];
    if (toTake.length) blocks.push({ t: "highlight", small: true, lines: [`${tp("clinic.rx.labsToTake")} ${toTake.join(" · ")}`] });
    if (next) {
      const when = [next.date, next.time ? tp("clinic.paper.next.about", { time: next.time }) : "", next.turn ? tp("clinic.paper.next.turn", { turn: next.turn }) : ""].filter(Boolean).join(", ");
      blocks.push({
        t: "highlight",
        small: true,
        title: tp("clinic.paper.next.title"),
        lines: [
          when,
          ...(next.services.length ? [`${tp("clinic.paper.next.services")}: ${next.services.join(", ")}`] : []),
          ...(next.labs.length ? [`${tp("clinic.paper.next.labs")}: ${next.labs.join(", ")}`] : []),
          ...(next.note ? [next.note] : []),
        ].filter(Boolean),
      });
    }
    if (visitPaper) {
      const c = doctorContact(d.doctor, pl);
      const sign = parts.sign ? renderDocument(parts.sign, values).replace(/[\s_]+$/, "") || null : null;
      const contact = c ? [c.name, c.phone ? `${tp("clinic.paper.foot.phone")}: ${c.phone}` : "", c.telegram ? `${tp("clinic.paper.foot.telegram")}: ${c.telegram}` : ""].filter(Boolean) : [];
      if (d.short && c) {
        const phone = c.phone ? `${c.messengers ? "Telegram, WhatsApp" : tp("clinic.paper.foot.phone")}: ${c.phone}` : "";
        const telegram = c.telegram && !c.messengers ? `${tp("clinic.paper.foot.telegram")}: ${c.telegram}` : "";
        blocks.push({ t: "foot", sign: null, contact: [`____________________  ${c.name}`, phone, telegram].filter(Boolean) });
      } else if (sign || contact.length) blocks.push({ t: "foot", sign, contact });
    }
    return { paper: mk("document", d.template.name, blocks), attachments: [], day: e.startedAt };
  }

  if (ref.kind === "prescription") {
    const data = await prescriptionForPrint(ctx, ref.encounterId, meta, via);
    const e = data.encounter;
    const rx = e.prescriptions.filter((p) => p.status === "ACTIVE");
    const info = await inClinic(ctx, async (tx) =>
      e.doctorProfileId ? tx.doctorProfile.findUnique({ where: { id: e.doctorProfileId }, select: { specialty: true, licenseNumber: true, membership: { select: { user: { select: { fullName: true } } } } } }) : null,
    );
    const blocks: PaperBlock[] = [
      { t: "fields", rows: [[t("clinic.billing.patient"), fullName(e.patient)], [t("clinic.patients.birthDate"), birthText(e.patient.birthDate, e.patient.birthYearOnly)], [t("clinic.patients.mrn"), e.patient.mrn], [t("diagnostics.date"), dmy(e.startedAt, tz)]] },
    ];
    const lines = prescriptionLines(rx, t);
    rx.forEach((p, i) => {
      blocks.push({ t: "text", text: `Rp.: ${lines[i]!.replace(/^\d+\.\s*/, `${i + 1}. `)}`, bold: true });
      if (p.instructions) blocks.push({ t: "text", text: p.instructions });
    });
    const schedule = intakeSchedule(rx);
    if (schedule) blocks.push({ t: "highlight", title: t("clinic.rx.intakeTimes"), lines: schedule.split("\n") });
    const labs = labNames(data, t);
    if (labs.length) blocks.push({ t: "highlight", title: t("clinic.rx.labsToTake"), lines: labs });
    const next = nextVisitText(data, t);
    if (next) blocks.push({ t: "text", text: `${t("clinic.rx.nextVisitLine")} ${next}`, bold: true });
    const doctor = info ? [info.membership.user.fullName, t(`specialties.${info.specialty}`), info.licenseNumber ? `${t("clinic.rx.license")} ${info.licenseNumber}` : null].filter(Boolean).join(" · ") : "—";
    blocks.push({ t: "signature", text: `${t("clinic.rx.doctor")}: ${doctor}` });
    return { paper: mk("prescription", t("clinic.rx.paperTitle"), blocks, t("clinic.rx.notElectronic")), attachments: [], day: e.startedAt };
  }

  if (ref.kind === "lab") {
    const d = await labOrderForPrint(ctx, ref.orderId, meta, via);
    const o = d.order;
    const blocks: PaperBlock[] = [
      {
        t: "fields",
        rows: [
          [t("diagnostics.patient"), `${fullName(o.patient)}, ${birthText(o.patient.birthDate)} · ${o.patient.mrn}`],
          [t("clinic.lab.number"), o.number],
          [t("clinic.lab.orderedBy"), o.doctor.membership.user.fullName],
          [t("clinic.lab.verifiedAt"), `${dmy(o.verifiedAt!, tz)} ${hm(o.verifiedAt!, tz)}`],
        ],
      },
    ];
    for (const item of o.items) {
      blocks.push({ t: "heading", text: item.name });
      const rows = [...item.results].sort((a, b) => a.analyte.sortOrder - b.analyte.sortOrder || a.analyte.name.localeCompare(b.analyte.name));
      if (!rows.length) {
        blocks.push({ t: "text", text: "—" });
        continue;
      }
      blocks.push({
        t: "table",
        head: [t("clinic.labTests.name"), t("clinic.lab.value"), t("clinic.lab.unit"), t("clinic.lab.reference")],
        rows: rows.map((r) => ({
          strong: r.flag !== "NORMAL",
          cells: [r.analyte.name, r.flag === "NORMAL" ? r.value.toString() : `${r.value.toString()} ${r.flag === "HIGH" ? "↑" : "↓"} (${t(`labFlag.${r.flag}`)})`, r.unit ?? "", range(r.refLow, r.refHigh)],
        })),
      });
    }
    blocks.push({ t: "signature", text: `${t("clinic.lab.verifiedBy")}: ${d.verifiedBy ?? "—"}` });
    return { paper: mk("lab", t("clinic.lab.reportTitle"), blocks), attachments: [], day: o.verifiedAt! };
  }

  const d = await diagnosticForPrint(ctx, ref.resultId, meta, via);
  const r = d.result;
  const blocks: PaperBlock[] = [
    { t: "fields", rows: [[t("diagnostics.patient"), `${fullName(d.patient)}, ${birthText(d.patient.birthDate, d.patient.birthYearOnly)} · ${d.patient.mrn}`], [t("diagnostics.date"), `${dmy(r.performedAt, tz)} ${hm(r.performedAt, tz)}`]] },
  ];
  const snap = r.templateSnapshot as { fields: TemplateField[]; body: string } | null;
  if (snap) {
    // The same layout as the printed report: its headings, and each measure with its arrow when out of range.
    let buf: string[] = [];
    const flush = () => {
      if (buf.length) blocks.push({ t: "text", text: buf.join("\n") });
      buf = [];
    };
    const { fullBlank } = await paperOptionsOfUser(ctx, r.performedById);
    for (const b of layoutReport(snap.body, r.data as Record<string, string>, snap.fields, { full: fullBlank })) {
      if (b.t === "heading") {
        flush();
        blocks.push({ t: "heading", text: b.text });
      } else if (b.t === "table") {
        for (const row of b.rows) buf.push(row.map((c) => `${c.label} ${cellValue(c)}${c.norm ? ` (${c.norm})` : ""}`).join(" · "));
      } else buf.push(b.parts.map((p) => (p.flag ? `${p.text} ${p.flag === "HIGH" ? "↑" : "↓"}` : p.text)).join(""));
    }
    flush();
  } else {
    const fields = DIAGNOSTIC_FIELDS[r.kind as DiagnosticKindKey].filter((f) => r.data[f.key] !== undefined);
    if (fields.length) {
      blocks.push({
        t: "table",
        head: [t("diagnostics.kindLabel"), t("clinic.lab.value")],
        rows: fields.map((f) => ({ cells: [t(`diagnostics.field.${f.key}`), `${String(r.data[f.key])}${f.type === "number" && f.unit ? ` ${t(`diagnostics.unit.${unitKey(f.unit)}`)}` : ""}`] })),
      });
    }
  }
  blocks.push({ t: "heading", text: `${t("diagnostics.conclusion")}:` }, { t: "text", text: r.conclusion });
  // The device's pictures go into the paper; its own PDFs travel next to it as they are.
  const files = await inClinic(ctx, (tx) => tx.diagnosticFile.findMany({ where: { resultId: r.id }, orderBy: { createdAt: "asc" }, select: { content: true, mimeType: true } }));
  const attachments: PaperAttachment[] = [];
  for (const f of files) {
    const bytes = new Uint8Array(f.content);
    const mime = sniffImage(bytes);
    if (mime) blocks.push({ t: "image", image: { bytes, mime } });
    else if (f.mimeType === "application/pdf") attachments.push({ bytes, mime: "application/pdf" });
  }
  blocks.push({ t: "signature", text: `${t("diagnostics.doctorSign")}: ______________ ${d.authorName}` });
  return { paper: mk("study", r.title, blocks), attachments, day: r.performedAt };
}

function range(low: { toString(): string } | null, high: { toString(): string } | null) {
  if (low && high) return `${strip(low.toString())}–${strip(high.toString())}`;
  if (low) return `≥ ${strip(low.toString())}`;
  if (high) return `≤ ${strip(high.toString())}`;
  return "—";
}
