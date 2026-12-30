import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic } from "../clinic/context";
import { getTemplate, isVisitPaper, parseNoteContent } from "../clinic/templates";
import { DomainError } from "../errors";
import { NOTE_SECTIONS, getEncounter, getMedicalRecord, loadEncounter, saveDraft } from "./record";
import { printOnlyAtDesk as printOnlyAtDeskFor } from "../clinic/policy";
import { addDays, instantToLocalDate, localToInstant } from "../scheduling/time";
import type { Tx } from "../db";
import { returnVisitOf } from "../appointments/return-visit";
import { lockPatientPapers, markHandedOver, refuseWithheld, withheldPapers, type PaperMark } from "./handover";
import { type DeskPrintGate, paidGate, printsAtDesk } from "./print-rules";

export type { DeskPrintGate } from "./print-rules";
export { printsAtDesk } from "./print-rules";

/**
 * Applies a note template to the doctor's draft note: only EMPTY sections are
 * filled, so nothing the doctor already wrote is overwritten.
 */
export async function applyNoteTemplate(ctx: ClinicContext, encounterId: string, templateId: string, meta: RequestMeta) {
  const template = await getTemplate(ctx, templateId);
  if (template.kind !== "NOTE") throw new DomainError("errors.notFound");
  const { encounter, isOwn } = await getEncounter(ctx, encounterId, meta);
  if (!isOwn) throw new DomainError("errors.notYourPatient");
  const draft = encounter.notes.find((n) => n.status === "DRAFT" && n.authorId === ctx.principal.user.id);
  if (!draft) throw new DomainError("errors.noDraftNote");
  const fill = parseNoteContent(template.content);
  const merged = Object.fromEntries(NOTE_SECTIONS.map((s) => [s, (draft[s] ?? "").trim() ? draft[s] : fill[s]])) as Record<(typeof NOTE_SECTIONS)[number], string>;
  await saveDraft(ctx, draft.id, merged, meta);
}

/**
 * The visit's own papers: refused when the consultation was taken off the bill and not paid again,
 * otherwise remembered as handed over (from then on its money is not returned). Returns what else of
 * the visit may not be on the paper.
 */
export async function handOverVisit(tx: Tx, ctx: ClinicContext, e: { id: string; patientId: string; startedAt: Date }, opts?: PaperVia & { hold?: boolean }) {
  await lockPatientPapers(tx, e.patientId);
  const { appointmentId } = await tx.encounter.findUniqueOrThrow({ where: { id: e.id }, select: { appointmentId: true } });
  const withheld = await withheldPapers(tx, ctx, e.patientId, e.startedAt);
  refuseWithheld(withheld.visit(appointmentId));
  const hand = opts?.via !== "portal" && opts?.hold !== true;
  if (hand) await markHandedOver(tx, ctx, e.patientId, [{ kind: "visit", refId: e.id, resultAt: e.startedAt }]);
  return { withheld, hand };
}

/** The lab results that may be on the visit's paper, remembered as handed over with it. */
async function handOverLabs(tx: Tx, ctx: ClinicContext, patientId: string, rows: PaperLabResult[], h: Awaited<ReturnType<typeof handOverVisit>>): Promise<PaperLabResult[]> {
  const kept = rows.filter((r) => h.withheld.test(r.serviceId) === null);
  const marks = new Map(kept.map((r): [string, PaperMark] => [r.itemId, { kind: "lab", refId: r.itemId, serviceId: r.serviceId, resultAt: r.orderedAt }]));
  if (h.hand) await markHandedOver(tx, ctx, patientId, [...marks.values()]);
  return kept;
}

/**
 * Everything a printed document may show for one visit. Access follows the
 * medical-record rules (care relationship, audited); printing is audited too.
 */
/** How a paper leaves the clinic: printed, or sent as a file to the patient's Telegram (audited apart). */
/** How a paper leaves the clinic: printed, sent to Telegram, or kept as the patient's portal copy right after printing (audited apart, so a print is never counted twice). */
export type PaperVia = { via?: "print" | "telegram" | "portal" };

export async function documentForVisit(ctx: ClinicContext, encounterId: string, templateId: string, meta: RequestMeta, opts?: PaperVia) {
  const template = await getTemplate(ctx, templateId);
  if (template.kind !== "DOCUMENT") throw new DomainError("errors.notFound");
  const desk = await printsAtDesk(ctx, ctx.permissions.has("emr.read"));
  const e = desk ? await deskEncounter(ctx, encounterId) : (await getEncounter(ctx, encounterId, meta)).encounter;
  const extra = await inClinic(ctx, async (tx) => {
    // A consent or a certificate given while the visit goes on is not the visit's result yet.
    const handed = await handOverVisit(tx, ctx, e, { ...opts, hold: e.status !== "CLOSED" && !isVisitPaper(template.content) });
    const tenant = await tx.tenant.findUniqueOrThrow({ where: { id: ctx.tenant.id }, select: { name: true, legalName: true, address: true, contactPhone: true } });
    const doctor = e.doctorProfileId
      ? await tx.doctorProfile.findUnique({ where: { id: e.doctorProfileId }, select: { specialty: true, contactPhone: true, contactTelegram: true, paperName: true, phoneMessengers: true, membership: { select: { user: { select: { fullName: true } } } } } })
      : null;
    // Lab tests ordered in this visit and not yet taken: printed highlighted so the patient does not skip them.
    const labs = await labsToTakeIn(tx, e.id);
    // The patient's first visit here: a certificate says "treated from … to …".
    const careSince = (await tx.encounter.findFirst({ where: { patientId: e.patientId }, orderBy: { startedAt: "asc" }, select: { startedAt: true } }))?.startedAt ?? null;
    const next = await nextVisitOn(tx, e.id, ctx.tenant.timezone);
    // The visit's own lab results, on the visit paper itself when its doctor wants them there.
    const paper = e.doctorProfileId ? await tx.doctorProfile.findUnique({ where: { id: e.doctorProfileId }, select: { paperLabResults: true, paperOneSheet: true, paperShort: true } }) : null;
    const short = (paper?.paperShort ?? false) && isVisitPaper(template.content);
    const labResults = short || paper?.paperLabResults === false ? [] : await handOverLabs(tx, ctx, e.patientId, await visitLabResults(tx, { id: e.id, patientId: e.patientId, startedAt: e.startedAt }, ctx.tenant.timezone), handed);
    await auditClinic(tx, ctx, meta, { action: opts?.via === "telegram" ? "document.sent_telegram" : opts?.via === "portal" ? "document.kept_portal" : desk ? "document.printed_at_desk" : "document.printed", entityType: "Encounter", entityId: e.id, metadata: { templateId } });
    return { tenant, doctor, ...labs, careSince, ...next, labResults, oneSheet: paper?.paperOneSheet ?? true, labsOnPaper: paper?.paperLabResults ?? true, short };
  });
  const note = [...e.notes].reverse().find((n) => n.status === "SIGNED") ?? e.notes[e.notes.length - 1] ?? null;
  return { template, encounter: e, note, ...extra };
}

/**
 * The built-in visit conclusion for the patient ("Qabul xulosasi"): complaints,
 * examination, measurements, diagnoses, the day's study conclusions, medicines
 * with their hours, tests still to take, advice and the next visit - laid out
 * like a Word document. No prices and no internal record data (audit,
 * amendments, other visits). Same rules as any visit paper; audited.
 */
export async function visitSummaryForPrint(ctx: ClinicContext, encounterId: string, meta: RequestMeta, opts?: PaperVia) {
  if (!ctx.permissions.has("emr.read") && !ctx.permissions.has("documents.print")) throw new DomainError("errors.forbidden");
  const desk = await printsAtDesk(ctx, ctx.permissions.has("emr.read"));
  const e = desk ? await deskEncounter(ctx, encounterId) : (await getEncounter(ctx, encounterId, meta)).encounter;
  const tz = ctx.tenant.timezone;
  const day = instantToLocalDate(e.startedAt, tz);
  const extra = await inClinic(ctx, async (tx) => {
    const handed = await handOverVisit(tx, ctx, e, opts);
    const doctor = e.doctorProfileId
      ? await tx.doctorProfile.findUnique({ where: { id: e.doctorProfileId }, select: { specialty: true, licenseNumber: true, contactPhone: true, contactTelegram: true, membership: { select: { user: { select: { fullName: true } } } } } })
      : null;
    const labs = await labsToTakeIn(tx, e.id);
    const allStudies = await tx.diagnosticResult.findMany({
      where: { patientId: e.patientId, enteredInErrorAt: null, OR: [{ encounterId: e.id }, { performedAt: { gte: localToInstant(day, 0, tz), lt: localToInstant(addDays(day, 1), 0, tz) } }] },
      select: { id: true, title: true, kind: true, conclusion: true, performedAt: true },
      orderBy: { performedAt: "asc" },
    });
    const studies = allStudies.filter((r) => handed.withheld.study(r) === null);
    if (handed.hand) await markHandedOver(tx, ctx, e.patientId, studies.map((r) => ({ kind: "study", refId: r.id, resultAt: r.performedAt })));
    const labResults = await handOverLabs(tx, ctx, e.patientId, await visitLabResults(tx, { id: e.id, patientId: e.patientId, startedAt: e.startedAt }, tz), handed);
    await auditClinic(tx, ctx, meta, { action: opts?.via === "telegram" ? "document.sent_telegram" : opts?.via === "portal" ? "document.kept_portal" : desk ? "document.printed_at_desk" : "document.printed", entityType: "Encounter", entityId: e.id, metadata: { paper: "visit_summary" } });
    return { doctor, ...labs, studies, labResults };
  });
  const note = [...e.notes].reverse().find((n) => n.status === "SIGNED") ?? e.notes[e.notes.length - 1] ?? null;
  return { encounter: e, note, ...extra };
}

/**
 * The desk (documents.print, no access to the medical record itself) prints a
 * finished visit's documents for the patient - only when the doctor has closed
 * the visit today and the cashier has settled the bill: every invoice of the
 * patient since the visit day is paid, void, or its debt approved by the cashier.
 */
export async function deskPrintGate(ctx: ClinicContext, encounterId: string): Promise<DeskPrintGate> {
  if (!ctx.permissions.has("documents.print")) throw new DomainError("errors.forbidden");
  return inClinic(ctx, async (tx) => {
    const enc = await loadEncounter(tx, encounterId);
    if (enc.status !== "CLOSED") return "notFinished";
    return paidGate(tx, ctx, enc.patientId, enc.startedAt);
  });
}

/** What the patient still has to do after the visit, as its papers say it (names of `labItems` / `bring` come from the lab catalogue, in the paper's language). */
export interface AfterVisit {
  /** Tests ordered in the clinic's laboratory and not yet taken. */
  labsToTake: string[];
  /** Tests the doctor ticked on the referral (catalogue keys) and wrote beside them. */
  labItems: string[];
  labNote: string;
  /** What the next-visit plan asks to bring. */
  bring: string[];
  nextNote: string;
}

/**
 * The return visit for the paper's "next visit" block: the booking made from the doctor's date
 * (its time and the expected turn that day) and the services the plan says will be done then.
 */
export interface NextVisitOnPaper {
  returnVisit: { startsAt: Date; turn: number } | null;
  nextServices: string[];
}

async function nextVisitOn(tx: Tx, encounterId: string, tz: string): Promise<NextVisitOnPaper> {
  const booked = await returnVisitOf(tx, encounterId, tz);
  const plan = await tx.nextVisitPlan.findUnique({ where: { encounterId }, select: { serviceIds: true, status: true } });
  const ids = plan && plan.status !== "CANCELLED" ? plan.serviceIds : [];
  const services = ids.length ? await tx.service.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
  return {
    returnVisit: booked ? { startsAt: booked.startsAt, turn: booked.turn } : null,
    // In the order the doctor ticked them.
    nextServices: ids.map((id) => services.find((s) => s.id === id)?.name).filter((x): x is string => Boolean(x)),
  };
}

/** One verified lab value as printed on the visit paper. */
export interface PaperLabResult {
  test: string;
  analyte: string;
  value: string;
  unit: string;
  refLow: string | null;
  refHigh: string | null;
  flag: "NORMAL" | "LOW" | "HIGH";
  at: Date;
  itemId: string;
  serviceId: string;
  orderedAt: Date;
}

const num = (d: { toString(): string } | null) => (d === null ? null : d.toString().replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, ""));

/**
 * The verified lab results of a visit: orders made in it, and orders of the same patient made that
 * day outside any visit (the lab desk). In the order the lab lists them.
 */
export async function visitLabResults(tx: Tx, e: { id: string; patientId: string; startedAt: Date }, tz: string): Promise<PaperLabResult[]> {
  const day = instantToLocalDate(e.startedAt, tz);
  const orders = await tx.labOrder.findMany({
    where: {
      patientId: e.patientId,
      status: "VERIFIED",
      OR: [{ encounterId: e.id }, { encounterId: null, orderedAt: { gte: localToInstant(day, 0, tz), lt: localToInstant(addDays(day, 1), 0, tz) } }],
    },
    orderBy: { orderedAt: "asc" },
    take: 20,
    select: {
      verifiedAt: true,
      orderedAt: true,
      items: {
        orderBy: { name: "asc" },
        select: { id: true, serviceId: true, name: true, results: { select: { value: true, unit: true, refLow: true, refHigh: true, flag: true, analyte: { select: { name: true, sortOrder: true } } } } },
      },
    },
  });
  return orders.flatMap((o) =>
    o.items.flatMap((i) =>
      [...i.results]
        .sort((a, b) => a.analyte.sortOrder - b.analyte.sortOrder || a.analyte.name.localeCompare(b.analyte.name))
        .map((r) => ({ test: i.name, analyte: r.analyte.name, value: num(r.value)!, unit: r.unit, refLow: num(r.refLow), refHigh: num(r.refHigh), flag: r.flag, at: o.verifiedAt ?? o.orderedAt, itemId: i.id, serviceId: i.serviceId, orderedAt: o.orderedAt })),
    ),
  );
}

async function labsToTakeIn(tx: Tx, encounterId: string): Promise<AfterVisit> {
  const rows = await tx.labOrderItem.findMany({ where: { order: { encounterId, status: "ORDERED" } }, select: { name: true }, orderBy: { name: "asc" } });
  const referral = await tx.labReferral.findUnique({ where: { encounterId }, select: { items: true, note: true } });
  const plan = await tx.nextVisitPlan.findUnique({ where: { encounterId }, select: { labItems: true, note: true, status: true } });
  const planned = plan && plan.status !== "CANCELLED" ? plan : null;
  return {
    labsToTake: [...new Set(rows.map((x) => x.name))],
    labItems: referral?.items ?? [],
    labNote: referral?.note?.trim() ?? "",
    bring: planned?.labItems ?? [],
    nextNote: planned?.note?.trim() ?? "",
  };
}

/**
 * The paper prescription of a visit. The doctor prints it under the record
 * rules; the desk (or everyone, when the clinic prints only at the desk) once
 * the visit is finished and the bill settled. Printing at the desk is audited.
 */
export async function prescriptionForPrint(ctx: ClinicContext, encounterId: string, meta: RequestMeta, opts?: PaperVia) {
  if (!ctx.permissions.has("emr.read") && !ctx.permissions.has("documents.print")) throw new DomainError("errors.forbidden");
  if (!(await printsAtDesk(ctx, ctx.permissions.has("emr.read")))) {
    const { encounter } = await getEncounter(ctx, encounterId, meta);
    const labs = await inClinic(ctx, async (tx) => {
      await handOverVisit(tx, ctx, encounter, opts);
      return labsToTakeIn(tx, encounterId);
    });
    return { encounter, ...labs };
  }
  const encounter = await deskEncounter(ctx, encounterId);
  const labs = await inClinic(ctx, async (tx) => {
    await handOverVisit(tx, ctx, encounter, opts);
    await auditClinic(tx, ctx, meta, { action: opts?.via === "telegram" ? "prescription.sent_telegram" : opts?.via === "portal" ? "prescription.kept_portal" : "prescription.printed_at_desk", entityType: "Encounter", entityId: encounter.id });
    return labsToTakeIn(tx, encounter.id);
  });
  return { encounter, ...labs };
}

/** Desk rules for one diagnostic report (ultrasound, echo, ECG…): the patient's bills settled. */
export async function deskDiagnosticGate(ctx: ClinicContext, patientId: string, performedAt: Date): Promise<DeskPrintGate> {
  if (!ctx.permissions.has("documents.print")) throw new DomainError("errors.forbidden");
  return inClinic(ctx, (tx) => paidGate(tx, ctx, patientId, performedAt));
}

/**
 * What the desk can print for one of today's visits: the clinic's document
 * templates (when the visit has a record), the prescription (when there are
 * active medicines) and the patient's diagnostic reports of that day - with
 * the gate that decides whether printing is allowed now. No clinical content.
 */
export async function deskPrintables(ctx: ClinicContext, appointmentId: string) {
  if (!ctx.permissions.has("documents.print")) throw new DomainError("errors.forbidden");
  return inClinic(ctx, async (tx) => {
    const appt = await tx.appointment.findUnique({
      where: { id: appointmentId },
      select: { id: true, patientId: true, branchId: true, doctorProfileId: true, serviceId: true, startsAt: true, status: true, patient: { select: { mrn: true, lastName: true, firstName: true, middleName: true } } },
    });
    if (!appt || (ctx.branchIds && !ctx.branchIds.includes(appt.branchId))) throw new DomainError("errors.notFound");
    const enc = await tx.encounter.findFirst({ where: { appointmentId }, select: { id: true, status: true, startedAt: true, _count: { select: { prescriptions: { where: { status: "ACTIVE" } } } } } });
    const tz = ctx.tenant.timezone;
    const day = instantToLocalDate(enc?.startedAt ?? appt.startsAt, tz);
    const studies = await tx.diagnosticResult.findMany({
      where: { patientId: appt.patientId, enteredInErrorAt: null, performedAt: { gte: localToInstant(day, 0, tz), lt: localToInstant(addDays(day, 1), 0, tz) } },
      select: { id: true, title: true, kind: true, performedAt: true },
      orderBy: { performedAt: "asc" },
    });
    // Lab reports verified that day (results often come later than the visit: the patient collects them at the desk).
    const orders = await tx.labOrder.findMany({
      where: { patientId: appt.patientId, status: "VERIFIED", verifiedAt: { gte: localToInstant(day, 0, tz), lt: localToInstant(addDays(day, 1), 0, tz) } },
      select: { id: true, number: true, orderedAt: true, verifiedAt: true, items: { select: { name: true, serviceId: true }, orderBy: { name: "asc" } } },
      orderBy: { verifiedAt: "asc" },
    });
    // The lab tests the doctor wrote on the referral (printed for the patient to take to the lab).
    const referral = enc ? await tx.labReferral.findUnique({ where: { encounterId: enc.id }, select: { items: true, note: true } }) : null;
    // Studies and lab reports print as soon as they are done and paid (their own print pages check
    // exactly that); the visit's papers wait until the doctor has finished the visit too.
    const paid = await paidGate(tx, ctx, appt.patientId, enc?.startedAt ?? appt.startsAt);
    // Taken off the bill and not paid again: that paper stays closed, the others do not wait for it.
    const withheld = await withheldPapers(tx, ctx, appt.patientId, enc?.startedAt ?? appt.startsAt);
    const diagnostics = studies.map((r) => ({ id: r.id, title: r.title, performedAt: r.performedAt, withheld: withheld.study(r) }));
    const labOrders = [];
    for (const o of orders) {
      const w = await withheldPapers(tx, ctx, appt.patientId, o.orderedAt);
      const states = o.items.map((i) => w.test(i.serviceId));
      labOrders.push({ id: o.id, number: o.number, verifiedAt: o.verifiedAt, items: o.items, withheld: states.length && states.every(Boolean) ? states[0]! : null });
    }
    const gate: DeskPrintGate = enc && enc.status !== "CLOSED" ? "notFinished" : paid !== "ok" ? paid : ((enc && withheld.visit(appointmentId)) ?? "ok");
    return { appointment: appt, encounterId: enc?.status === "CLOSED" ? enc.id : null, hasPrescription: (enc?._count.prescriptions ?? 0) > 0, hasReferral: Boolean(referral && (referral.items.length || referral.note?.trim())), diagnostics, labOrders, gate, resultsGate: paid };
  });
}

async function deskEncounter(ctx: ClinicContext, encounterId: string) {
  const gate = await deskPrintGate(ctx, encounterId);
  if (gate !== "ok") throw new DomainError(`errors.deskPrint.${gate}`);
  return inClinic(ctx, async (tx) => {
    const encounter = await tx.encounter.findUniqueOrThrow({
      where: { id: encounterId },
      include: {
        patient: { select: { id: true, mrn: true, lastName: true, firstName: true, middleName: true, birthDate: true, birthYearOnly: true, sex: true, address: true } },
        notes: { include: { amendments: true }, orderBy: { createdAt: "asc" } },
        diagnoses: { where: { status: { not: "ENTERED_IN_ERROR" } }, orderBy: { recordedAt: "asc" } },
        vitals: { orderBy: { measuredAt: "desc" } },
        prescriptions: { orderBy: { createdAt: "asc" } },
        appointment: { select: { id: true, status: true, startsAt: true } },
      },
    });
    const dayStart = localToInstant(instantToLocalDate(encounter.startedAt, ctx.tenant.timezone), 0, ctx.tenant.timezone);
    const deskVitals = await tx.vitalSign.findMany({ where: { patientId: encounter.patientId, encounterId: null, measuredAt: { gte: dayStart, lte: encounter.closedAt ?? new Date() } }, orderBy: { measuredAt: "desc" } });
    encounter.vitals = [...encounter.vitals, ...deskVitals].sort((a, b) => +b.measuredAt - +a.measuredAt);
    return encounter;
  });
}

/**
 * A printed extract of the patient's record ("ko'chirma"): only for people with
 * a care relationship (or oversight); never at the desk, and not when the
 * clinic prints only at the desk unless the person has documents.print. Audited.
 */
export async function recordExtractForPrint(ctx: ClinicContext, patientId: string, meta: RequestMeta) {
  if (!ctx.permissions.has("emr.read")) throw new DomainError("errors.forbidden");
  if ((await printOnlyAtDeskFor(ctx)) && !ctx.permissions.has("documents.print")) throw new DomainError("errors.deskPrint.atDesk");
  const record = await getMedicalRecord(ctx, patientId, meta);
  if (record.access.mode !== "care" && record.access.mode !== "oversight") throw new DomainError("errors.forbidden");
  const doctor = await inClinic(ctx, async (tx) => {
    await auditClinic(tx, ctx, meta, { action: "record.extract_printed", entityType: "Patient", entityId: patientId });
    const me = await tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { specialty: true } });
    return { fullName: ctx.principal.user.fullName, specialty: me?.specialty ?? null };
  });
  return { ...record, printedBy: doctor };
}
