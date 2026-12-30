import "server-only";
import { consumeForVisit } from "../inventory/consumables";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic } from "../clinic/context";
import { DomainError } from "../errors";
import { uuidv7 } from "../security/crypto";
import { instantToLocalDate } from "../scheduling/time";
import { scheduleVisitCheckIn } from "../notifications/notifications";
import { syncReturnVisit } from "../appointments/return-visit";
import { withRecordAccess } from "./access";
import { nextPlanFields, syncNextVisitPlan } from "./next-visit-plan";
import { loadEncounter, noteHash, ownOpenEncounter } from "./record";

/**
 * The doctor's visit sheet ("Ko'rik varag'i") — the paper the doctor used to
 * fill in Word, as one form: complaints, history, examination, diagnosis
 * (main / accompanying / complication, free text, one per line), recommendations
 * and the next visit. One save writes everything in ONE transaction:
 *  - the doctor's draft note (or signs it on "finish": immutable + hash);
 *  - this visit's diagnoses follow the text: new lines are recorded (with the
 *    ICD-10 code the clinic already used for the same wording), lines the doctor
 *    removed are marked "entered in error" (never deleted);
 *  - "finish" also closes the visit (the appointment becomes completed).
 */

const text = (max: number) => z.string().max(max, "validation.tooLong").default("");
const dxText = z
  .string()
  .max(3000, "validation.tooLong")
  .default("")
  .transform((v) => [...new Set(v.split(/\r?\n/).map((l) => l.trim().replace(/\s+/g, " ")).filter((l) => l.length >= 2))]);

export const visitSheetSchema = z
  .object({
    complaints: text(10_000),
    history: text(10_000),
    examination: text(10_000),
    plan: text(10_000),
    dxPrimary: dxText,
    dxSecondary: dxText,
    dxComplication: dxText,
    nextVisitDate: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "validation.date")]).default(""),
    // What will be done at the next visit; absent = the sheet did not show it, the plan stays.
    nextPlan: z.object(nextPlanFields).optional(),
  })
  .superRefine((v, c) => {
    for (const k of ["dxPrimary", "dxSecondary", "dxComplication"] as const) {
      if (v[k].some((l) => l.length > 1000)) c.addIssue({ code: "custom", message: "validation.tooLong", path: [k] });
      if (v[k].length > 20) c.addIssue({ code: "custom", message: "validation.tooLong", path: [k] });
    }
  });
export type VisitSheetInput = z.input<typeof visitSheetSchema>;

const KIND_OF = { dxPrimary: "PRIMARY", dxSecondary: "SECONDARY", dxComplication: "COMPLICATION" } as const;

/** The note's assessment: the diagnoses as written (the sheet's own lines, in order). */
export function assessmentText(v: { dxPrimary: string[]; dxSecondary: string[]; dxComplication: string[] }): string {
  return [...v.dxPrimary, ...v.dxSecondary, ...v.dxComplication].join("\n");
}

export async function saveVisitSheet(ctx: ClinicContext, encounterId: string, raw: unknown, finish: boolean, meta: RequestMeta): Promise<void> {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  if (finish && !ctx.permissions.has("emr.sign")) throw new DomainError("errors.forbidden");
  const input = visitSheetSchema.parse(raw);
  const today = instantToLocalDate(new Date(), ctx.tenant.timezone);
  if (input.nextVisitDate && input.nextVisitDate <= today) throw new DomainError("errors.nextVisitPast");
  const enc = await inClinic(ctx, (tx) => loadEncounter(tx, encounterId));

  await withRecordAccess(ctx, enc.patientId, meta, { auditView: false }, async (tx, access) => {
    const e = await ownOpenEncounter(tx, enc.id, access.doctorProfileId);
    const draft = await tx.clinicalNote.findFirst({ where: { encounterId: e.id, authorId: ctx.principal.user.id, status: "DRAFT" }, orderBy: { createdAt: "asc" } });
    if (!draft) throw new DomainError("errors.noDraftNote");
    // A visit is finished with a diagnosis, or — a study-only visit (ultrasound, echo) — with its saved result.
    if (finish && input.dxPrimary.length === 0 && (await tx.diagnosticResult.count({ where: { encounterId: e.id, enteredInErrorAt: null } })) === 0) throw new DomainError("errors.assessmentRequired");

    // Diagnoses of this visit follow the sheet's text.
    const existing = await tx.diagnosis.findMany({ where: { encounterId: e.id, status: { not: "ENTERED_IN_ERROR" } }, select: { id: true, kind: true, description: true, recordedById: true } });
    const wanted = (Object.keys(KIND_OF) as (keyof typeof KIND_OF)[]).flatMap((k) => input[k].map((description) => ({ kind: KIND_OF[k], description })));
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
    for (const d of existing) {
      if (d.recordedById !== ctx.principal.user.id) continue; // another doctor's diagnosis is theirs to change
      if (!wanted.some((w) => w.kind === d.kind && same(w.description, d.description))) {
        await tx.diagnosis.update({ where: { id: d.id }, data: { status: "ENTERED_IN_ERROR" }, select: { id: true } });
        await auditClinic(tx, ctx, meta, { action: "diagnosis.status_changed", entityType: "Diagnosis", entityId: d.id, metadata: { status: "ENTERED_IN_ERROR", via: "visit_sheet" } });
      }
    }
    const toAdd = wanted.filter((w) => !existing.some((d) => d.kind === w.kind && same(w.description, d.description)));
    if (toAdd.length) {
      // The clinic's own ICD-10 code for the same wording, when it used one before.
      const known = await tx.diagnosis.findMany({
        where: { icd10Code: { not: "" }, status: { not: "ENTERED_IN_ERROR" }, OR: toAdd.map((w) => ({ description: { equals: w.description, mode: "insensitive" as const } })) },
        select: { icd10Code: true, description: true },
        orderBy: { recordedAt: "desc" },
        take: 200,
      });
      for (const w of toAdd) {
        const id = uuidv7();
        const code = known.find((k) => same(k.description, w.description))?.icd10Code ?? "";
        await tx.diagnosis.create({ data: { id, tenantId: ctx.tenant.id, patientId: e.patientId, encounterId: e.id, icd10Code: code, description: w.description, kind: w.kind, recordedById: ctx.principal.user.id }, select: { id: true } });
        await auditClinic(tx, ctx, meta, { action: "diagnosis.recorded", entityType: "Diagnosis", entityId: id, metadata: { via: "visit_sheet" } });
      }
    }

    const sections = { complaints: input.complaints, history: input.history, examination: input.examination, assessment: assessmentText(input), plan: input.plan };
    if (finish) {
      const signedAt = new Date();
      const signedById = ctx.principal.user.id;
      const contentHash = noteHash({ id: draft.id, patientId: draft.patientId, signedById, signedAt, ...sections });
      await tx.clinicalNote.update({ where: { id: draft.id }, data: { ...sections, status: "SIGNED", signedAt, signedById, contentHash }, select: { id: true } });
      await auditClinic(tx, ctx, meta, { action: "note.signed", entityType: "ClinicalNote", entityId: draft.id });
    } else {
      await tx.clinicalNote.update({ where: { id: draft.id }, data: sections, select: { id: true } });
      await auditClinic(tx, ctx, meta, { action: "note.draft_saved", entityType: "ClinicalNote", entityId: draft.id });
    }

    const next = input.nextVisitDate ? new Date(`${input.nextVisitDate}T00:00:00Z`) : null;
    if ((e.nextVisitDate?.getTime() ?? null) !== (next?.getTime() ?? null)) {
      await tx.encounter.update({ where: { id: e.id }, data: { nextVisitDate: next }, select: { id: true } });
      await auditClinic(tx, ctx, meta, { action: "encounter.next_visit_set", entityType: "Encounter", entityId: e.id, metadata: { set: Boolean(next) } });
    }
    // "Come back on …": booked on that day, so the desk sees the patient in that day's queue.
    await syncReturnVisit(tx, ctx, e, input.nextVisitDate || null, meta);
    if (input.nextPlan) await syncNextVisitPlan(tx, ctx, e, input.nextPlan, next, meta);

    if (finish) {
      const now = new Date();
      await tx.encounter.update({ where: { id: e.id }, data: { status: "CLOSED", closedAt: now }, select: { id: true } });
      if (e.appointmentId) await tx.appointment.update({ where: { id: e.appointmentId }, data: { status: "COMPLETED", completedAt: now }, select: { id: true } });
      await auditClinic(tx, ctx, meta, { action: "encounter.closed", entityType: "Encounter", entityId: e.id });
      await scheduleVisitCheckIn(tx, ctx.tenant.id, { id: e.id, patientId: e.patientId, doctorProfileId: e.doctorProfileId, closedAt: now }, ctx.tenant.timezone);
    }
  });
  if (finish) await consumeForVisit(ctx, enc.id, meta);
}

/** Imported visit papers only: a study's report (ultrasound, echo) has no sheet sections to carry over. */
const VISIT_PAPER = { OR: [{ complaints: { not: "" } }, { examination: { not: "" } }, { dxPrimary: { not: "" } }, { plan: { not: "" } }] };

/**
 * The patient's last signed visit before this one, for "Copy from the last
 * visit": its note sections and its diagnoses by kind. Called after
 * getEncounter() has checked (and audited) access to this patient's record.
 */
export async function previousVisitSheet(ctx: ClinicContext, encounter: { id: string; patientId: string; startedAt: Date }) {
  if (!ctx.permissions.has("emr.write")) return null;
  return inClinic(ctx, async (tx) => {
    const note = await tx.clinicalNote.findFirst({
      where: { patientId: encounter.patientId, status: "SIGNED", encounterId: { not: encounter.id }, encounter: { startedAt: { lt: encounter.startedAt } } },
      orderBy: { signedAt: "desc" },
      select: { encounterId: true, signedAt: true, complaints: true, history: true, examination: true, plan: true },
    });
    // An earlier paper imported from the doctor's Word files, when it is newer than the last signed sheet
    // (or there is none): carried over the same way ("from the last visit"), dated today on the new sheet.
    const imported = await tx.importedPaper.findFirst({
      where: { tenantId: ctx.tenant.id, patientId: encounter.patientId, paperDate: { lt: encounter.startedAt, ...(note?.signedAt ? { gt: note.signedAt } : {}) }, ...VISIT_PAPER },
      orderBy: { paperDate: "desc" },
      select: { paperDate: true, complaints: true, history: true, examination: true, plan: true, dxPrimary: true, dxSecondary: true, dxComplication: true },
    });
    if (imported) {
      const { paperDate, ...values } = imported;
      return { encounterId: "", signedAt: paperDate, ...values };
    }
    if (!note) return null;
    const dx = await tx.diagnosis.findMany({ where: { encounterId: note.encounterId, status: { not: "ENTERED_IN_ERROR" } }, select: { kind: true, description: true }, orderBy: { recordedAt: "asc" } });
    const lines = (k: string) => dx.filter((d) => d.kind === k).map((d) => d.description).join("\n");
    return { encounterId: note.encounterId, signedAt: note.signedAt, complaints: note.complaints ?? "", history: note.history ?? "", examination: note.examination ?? "", plan: note.plan ?? "", dxPrimary: lines("PRIMARY"), dxSecondary: lines("SECONDARY"), dxComplication: lines("COMPLICATION") };
  });
}
