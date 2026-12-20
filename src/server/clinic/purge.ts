import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { DomainError } from "../errors";
import { logger } from "../logger";
import { auditClinic, inClinic, requirePermission } from "./context";
import { syncPatientFiles } from "./data-mode";

/**
 * Before real work starts: remove every patient entered while trying the
 * system out, with their queue entries, visits, records, invoices and
 * payments (see app_purge_patients in the migrations). Staff, services,
 * prices, templates, schedules and settings stay. Irreversible, so: clinic
 * owner only (checked here and again in PostgreSQL), and the owner types the
 * clinic's address (slug) to confirm. Audited with counts only.
 */
export const purgeSchema = z.object({ confirm: z.string().trim().max(100) });

export type PurgeCounts = { patients: number; appointments: number; encounters: number; invoices: number };

export async function purgeTestPatients(ctx: ClinicContext, raw: unknown, meta: RequestMeta): Promise<PurgeCounts> {
  requirePermission(ctx, "clinic.settings.manage");
  if (!ctx.roleKeys.includes("clinic_owner")) throw new DomainError("errors.ownerOnly");
  const { confirm } = purgeSchema.parse(raw);
  if (confirm.toLowerCase() !== ctx.tenant.slug.toLowerCase()) throw new DomainError("errors.purgeConfirm");
  const done = await inClinic(ctx, async (tx) => {
    const rows = await tx.$queryRaw<{ counts: Partial<PurgeCounts> }[]>`SELECT app_purge_patients() AS counts`;
    const c = rows[0]?.counts ?? {};
    const counts: PurgeCounts = { patients: Number(c.patients ?? 0), appointments: Number(c.appointments ?? 0), encounters: Number(c.encounters ?? 0), invoices: Number(c.invoices ?? 0) };
    await auditClinic(tx, ctx, meta, { action: "clinic.patients_purged", entityType: "Tenant", entityId: ctx.tenant.id, metadata: counts });
    return counts;
  });
  await removeFilesOnDisk(ctx.tenant.id);
  return done;
}

/** Local app: the patients' Excel copies go now; a file open in Excel goes at the next pass. */
async function removeFilesOnDisk(tenantId: string) {
  await syncPatientFiles(tenantId).catch(() => logger.warn("patient_files.cleanup_failed", { tenantId }));
}

export type DeletedPatientCounts = { appointments: number; encounters: number; invoices: number };

/**
 * Removes ONE patient of the clinic, whoever entered them, with their queue entries, visits, record,
 * invoices and payments (app_delete_patient). Irreversible, so: a doctor or the clinic owner only
 * (checked here and again in PostgreSQL), with an explicit confirmation. Audited with the id, the
 * counts and the money that was paid (it leaves the cash reports together with the patient).
 */
export const canDeletePatient = (ctx: ClinicContext) =>
  ctx.permissions.has("patients.read") && ctx.roleKeys.some((k) => k === "clinic_owner" || k === "doctor" || k === "head_doctor");

export async function deletePatient(ctx: ClinicContext, patientId: string, raw: unknown, meta: RequestMeta): Promise<DeletedPatientCounts> {
  if (!canDeletePatient(ctx)) throw new DomainError("errors.forbidden");
  if (!z.uuid().safeParse(patientId).success) throw new DomainError("errors.notFound");
  if ((raw as { confirm?: unknown })?.confirm !== "on") throw new DomainError("validation.confirmRequired");
  const done = await inClinic(ctx, async (tx) => {
    const paid = await tx.invoice.aggregate({ where: { tenantId: ctx.tenant.id, patientId }, _sum: { paidMinor: true } });
    let c: Partial<DeletedPatientCounts>;
    try {
      const rows = await tx.$queryRaw<{ counts: Partial<DeletedPatientCounts> }[]>`SELECT app_delete_patient(${patientId}::uuid) AS counts`;
      c = rows[0]?.counts ?? {};
    } catch (e) {
      if (String((e as Error)?.message).includes("not_found")) throw new DomainError("errors.notFound");
      throw e;
    }
    const counts: DeletedPatientCounts = { appointments: Number(c.appointments ?? 0), encounters: Number(c.encounters ?? 0), invoices: Number(c.invoices ?? 0) };
    await auditClinic(tx, ctx, meta, { action: "patient.deleted", entityType: "Patient", entityId: patientId, metadata: { ...counts, paidMinor: (paid._sum.paidMinor ?? 0n).toString() } });
    return counts;
  });
  await removeFilesOnDisk(ctx.tenant.id);
  return done;
}
