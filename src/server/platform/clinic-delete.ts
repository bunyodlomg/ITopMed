import "server-only";
import { z } from "zod";
import { recordAudit } from "../audit";
import type { PlatformPrincipal, RequestMeta } from "../auth/platform-auth";
import { removePatientFiles } from "../clinic/data-mode";
import { platformDb, withAppContext } from "../db";
import { DomainError } from "../errors";
import { logger } from "../logger";
import { hashIp } from "../security/crypto";

export interface DeletedClinic {
  patients: number;
  accounts: number;
  rows: number;
}

/**
 * Deletes a clinic for good with everything in it (platform_delete_clinic). Irreversible, so: SuperAdmin
 * only (checked here and again in PostgreSQL), the clinic's address typed to confirm, and a clinic that has
 * patients must have been archived first. The audit trail keeps what happened, with counts and what the
 * clinic had paid ITop Med - its invoices and payments go with it.
 */
export async function deleteClinic(actor: PlatformPrincipal, tenantId: string, raw: { confirm?: unknown }, meta: RequestMeta): Promise<DeletedClinic> {
  if (actor.user.role !== "SUPER_ADMIN") throw new DomainError("errors.forbidden");
  if (!z.uuid().safeParse(tenantId).success) throw new DomainError("errors.notFound");
  // Local app: the patients' Excel copies on this computer go too (the folder is known only while the clinic is).
  const files = await withAppContext({ tenantId }, (tx) => tx.clinicPolicy.findUnique({ where: { tenantId }, select: { patientFilesDir: true } }));
  const done = await platformDb().$transaction(
    async (tx) => {
      const t = await tx.tenant.findUnique({ where: { id: tenantId }, select: { slug: true, name: true, status: true } });
      if (!t) throw new DomainError("errors.notFound");
      if (String(raw.confirm ?? "").trim().toLowerCase() !== t.slug) throw new DomainError("errors.purgeConfirm");
      const paid = await tx.clinicPayment.aggregate({ where: { tenantId, voidedAt: null }, _sum: { amountMinor: true } });
      let r: DeletedClinic;
      try {
        const rows = await tx.$queryRaw<{ r: DeletedClinic }[]>`SELECT platform_delete_clinic(${tenantId}::uuid, ${t.slug}, ${actor.user.id}::uuid) AS r`;
        r = rows[0]!.r;
      } catch (e) {
        const message = String((e as Error)?.message);
        if (message.includes("archive_first")) throw new DomainError("errors.archiveFirst");
        if (/lock timeout|55P03/.test(message)) throw new DomainError("errors.clinicBusy");
        throw e;
      }
      await recordAudit(tx, {
        tenantId,
        actorType: "PLATFORM_USER",
        actorId: actor.user.id,
        action: "tenant.deleted",
        entityType: "Tenant",
        entityId: tenantId,
        ipHash: hashIp(meta.ip),
        userAgent: meta.userAgent,
        metadata: { slug: t.slug, name: t.name, status: t.status, patients: Number(r.patients), accounts: Number(r.accounts), rows: Number(r.rows), paidMinor: (paid._sum.amountMinor ?? 0n).toString() },
      });
      return { patients: Number(r.patients), accounts: Number(r.accounts), rows: Number(r.rows) };
    },
    // A clinic with thousands of patients takes a few seconds, a very large one about a minute.
    { maxWait: 5_000, timeout: 180_000 },
  );
  if (files?.patientFilesDir && (await removePatientFiles(files.patientFilesDir)) > 0) logger.warn("patient_files.cleanup_incomplete", { tenantId });
  return done;
}
