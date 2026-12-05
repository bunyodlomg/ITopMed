import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, canUseBranch, inClinic, requirePermission } from "../clinic/context";
import { DomainError } from "../errors";
import { uuidv7 } from "../security/crypto";
import { addDays, instantToLocalDate, localToInstant } from "../scheduling/time";
import { CARE_LOOKAHEAD_DAYS, CARE_LOOKBACK_DAYS, withRecordAccess } from "./access";

/**
 * Structured anamnesis (one row per patient) and the triage / nurse's-room
 * log. Both are clinical: read with the medical-record access rules, written
 * by clinical staff, never shown to the platform or the patient portal.
 * Audit entries carry no clinical content.
 */

const opt = <T extends z.ZodTypeAny>(s: T) => z.union([z.literal("").transform(() => undefined), s]).optional();
const yesNo = z.preprocess((v) => (v === "yes" ? true : v === "no" ? false : v === "" || v === undefined ? undefined : v), z.boolean().optional());
const text = (max: number) => opt(z.string().trim().max(max, "validation.tooLong"));

export const historySchema = z
  .object({
    pregnancy: opt(z.enum(["NO", "YES", "UNKNOWN"])),
    pregnancyWeeks: opt(z.coerce.number().int("validation.invalid").min(1, "validation.range").max(45, "validation.range")),
    priorMyocardialInfarction: yesNo,
    diabetes: opt(z.enum(["NO", "TYPE1", "TYPE2", "OTHER"])),
    smoking: opt(z.enum(["NEVER", "FORMER", "CURRENT"])),
    hypertensionYears: opt(z.coerce.number().int("validation.invalid").min(0, "validation.range").max(100, "validation.range")),
    hereditary: text(2000),
    surgeries: text(2000),
    otherNotes: text(4000),
  })
  .refine((v) => v.pregnancy === "YES" || v.pregnancyWeeks === undefined, { message: "validation.pregnancyWeeks", path: ["pregnancyWeeks"] });

export async function getPatientHistory(ctx: ClinicContext, patientId: string, meta: RequestMeta) {
  return withRecordAccess(ctx, patientId, meta, { auditView: false }, (tx) => tx.patientHistory.findUnique({ where: { patientId } }));
}

export async function savePatientHistory(ctx: ClinicContext, patientId: string, raw: unknown, meta: RequestMeta) {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  const input = historySchema.parse(raw);
  const data = {
    pregnancy: input.pregnancy ?? null,
    pregnancyWeeks: input.pregnancy === "YES" ? (input.pregnancyWeeks ?? null) : null,
    priorMyocardialInfarction: input.priorMyocardialInfarction ?? null,
    diabetes: input.diabetes ?? null,
    smoking: input.smoking ?? null,
    hypertensionYears: input.hypertensionYears ?? null,
    hereditary: input.hereditary ?? null,
    surgeries: input.surgeries ?? null,
    otherNotes: input.otherNotes ?? null,
    updatedById: ctx.principal.user.id,
  };
  await withRecordAccess(ctx, patientId, meta, { auditView: false }, async (tx, access) => {
    if (access.mode === "break_glass") throw new DomainError("errors.forbidden");
    await tx.patientHistory.upsert({ where: { patientId }, create: { patientId, tenantId: ctx.tenant.id, ...data }, update: data });
    await auditClinic(tx, ctx, meta, { action: "emr.history_saved", entityType: "Patient", entityId: patientId });
  });
}

// ───────────── Triage / nurse's room ─────────────

export const nursingSchema = z.object({
  kind: z.enum(["FIRST_AID", "MEDICATION", "NOTE"]),
  text: z.string().trim().min(1, "validation.required").max(2000, "validation.tooLong"),
  drug: text(200),
  dose: text(100),
  route: text(100),
  appointmentId: opt(z.uuid()),
});

/** Append-only: a wrong entry is corrected by a new one, never edited. */
export async function addNursingRecord(ctx: ClinicContext, patientId: string, raw: unknown, meta: RequestMeta): Promise<string> {
  requirePermission(ctx, "nursing.write");
  const input = nursingSchema.parse(raw);
  if (input.kind === "MEDICATION" && !input.drug) throw new DomainError("errors.drugRequired");
  const id = uuidv7();
  await withRecordAccess(ctx, patientId, meta, { auditView: false }, async (tx, access) => {
    if (access.mode === "break_glass") throw new DomainError("errors.forbidden");
    if (input.appointmentId && !(await tx.appointment.findFirst({ where: { id: input.appointmentId, patientId }, select: { id: true } }))) throw new DomainError("errors.notFound");
    await tx.nursingRecord.create({ data: { id, tenantId: ctx.tenant.id, patientId, appointmentId: input.appointmentId, kind: input.kind, text: input.text, drug: input.drug, dose: input.dose, route: input.route, recordedById: ctx.principal.user.id } });
    await auditClinic(tx, ctx, meta, { action: "nursing.recorded", entityType: "Patient", entityId: patientId, metadata: { kind: input.kind } });
  });
  return id;
}

type NursingRow = Awaited<ReturnType<typeof listNursingRecords>>[number];

/**
 * The nurse station's logs for all of today's waiting patients in ONE transaction
 * (it used to open one per patient: a few hundred ms with a full waiting room).
 * Same rules as `withRecordAccess`: emr.read; head doctors (emr.read_all) see all;
 * a doctor only patients in their care (visit or encounter in the care window);
 * other clinical staff only patients with an active visit today in their branches.
 * Patients outside those rules are left out (empty log), like the old per-patient
 * read whose refusal the page ignored. Latest `take` entries per patient.
 */
export async function listNursingRecordsFor(ctx: ClinicContext, patientIds: string[], take = 10): Promise<Map<string, NursingRow[]>> {
  const out = new Map<string, NursingRow[]>();
  const ids = [...new Set(patientIds)].filter((id) => z.uuid().safeParse(id).success);
  if (!ids.length || !ctx.permissions.has("emr.read")) return out;
  return inClinic(ctx, async (tx) => {
    let allowed = ids;
    if (!ctx.permissions.has("emr.read_all")) {
      const own = await tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { id: true } });
      if (own) {
        const now = Date.now();
        const since = new Date(now - CARE_LOOKBACK_DAYS * 86_400_000);
        const visits = await tx.appointment.findMany({ where: { patientId: { in: ids }, doctorProfileId: own.id, status: { not: "CANCELLED" }, startsAt: { gte: since, lte: new Date(now + CARE_LOOKAHEAD_DAYS * 86_400_000) } }, select: { patientId: true }, distinct: ["patientId"] });
        const encounters = await tx.encounter.findMany({ where: { patientId: { in: ids }, doctorProfileId: own.id, startedAt: { gte: since } }, select: { patientId: true }, distinct: ["patientId"] });
        const ok = new Set([...visits, ...encounters].map((r) => r.patientId));
        allowed = ids.filter((id) => ok.has(id));
      } else {
        const tz = ctx.tenant.timezone;
        const today = instantToLocalDate(new Date(), tz);
        const visits = await tx.appointment.findMany({
          where: { patientId: { in: ids }, status: { in: ["BOOKED", "CHECKED_IN", "IN_PROGRESS"] }, startsAt: { gte: localToInstant(today, 0, tz), lt: localToInstant(addDays(today, 1), 0, tz) } },
          select: { patientId: true, branchId: true },
        });
        const ok = new Set(visits.filter((v) => canUseBranch(ctx, v.branchId)).map((v) => v.patientId));
        allowed = ids.filter((id) => ok.has(id));
      }
    }
    if (!allowed.length) return out;
    // The latest `take` per patient (served by the tenantId+patientId+recordedAt index).
    const latest = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM (
        SELECT id, row_number() OVER (PARTITION BY "patientId" ORDER BY "recordedAt" DESC) AS n
        FROM "NursingRecord" WHERE "tenantId" = ${ctx.tenant.id}::uuid AND "patientId" = ANY(${allowed}::uuid[])
      ) r WHERE n <= ${take}`;
    if (!latest.length) return out;
    const rows = await tx.nursingRecord.findMany({ where: { id: { in: latest.map((r) => r.id) } }, orderBy: { recordedAt: "desc" } });
    const names = new Map((await tx.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.recordedById))] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
    for (const r of rows) {
      const list = out.get(r.patientId) ?? [];
      list.push({ ...r, recordedByName: names.get(r.recordedById) ?? "—" });
      out.set(r.patientId, list);
    }
    return out;
  });
}

export async function listNursingRecords(ctx: ClinicContext, patientId: string, meta: RequestMeta, take = 30) {
  return withRecordAccess(ctx, patientId, meta, { auditView: false }, async (tx) => {
    const rows = await tx.nursingRecord.findMany({ where: { patientId }, orderBy: { recordedAt: "desc" }, take });
    const names = new Map((await tx.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.recordedById))] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
    return rows.map((r) => ({ ...r, recordedByName: names.get(r.recordedById) ?? "—" }));
  });
}

