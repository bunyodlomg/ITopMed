import "server-only";
import { logger } from "../logger";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { inClinic } from "../clinic/context";
import { uuidv7 } from "../security/crypto";
import { buildPaper, paperTranslator, type PaperRef } from "./build";
import { renderPdf } from "./pdf";

/**
 * "My papers": after a paper is printed (or sent), its PDF is kept for the patient's portal, where the
 * QR code on the paper leads. Only when the clinic uses the patient portal. The copy is built through
 * the same print services (same access rules; audited "…kept_portal"), in the patient's language, and
 * replaces the earlier copy of the same paper. Never throws: a print must not fail because of it.
 */
export function paperRefKey(ref: PaperRef): string {
  switch (ref.kind) {
    case "document":
      return `doc:${ref.encounterId}:${ref.templateId}`;
    case "prescription":
      return `rx:${ref.encounterId}`;
    case "lab":
      return `lab:${ref.orderId}`;
    case "study":
      return `study:${ref.resultId}`;
  }
}

async function patientOf(ctx: ClinicContext, ref: PaperRef): Promise<{ id: string; locale: string | null } | null> {
  return inClinic(ctx, async (tx) => {
    const select = { patient: { select: { id: true, preferredLocale: true } } } as const;
    const row =
      ref.kind === "lab"
        ? await tx.labOrder.findUnique({ where: { id: ref.orderId }, select })
        : ref.kind === "study"
          ? await tx.diagnosticResult.findUnique({ where: { id: ref.resultId }, select })
          : await tx.encounter.findUnique({ where: { id: ref.encounterId }, select });
    return row ? { id: row.patient.id, locale: row.patient.preferredLocale } : null;
  });
}

export async function keepPaperForPatient(ctx: ClinicContext, ref: PaperRef, meta: RequestMeta): Promise<boolean> {
  if (!ctx.modules.has("patient_portal")) return false;
  try {
    const patient = await patientOf(ctx, ref);
    if (!patient) return false;
    const { t, locale } = await paperTranslator(patient.locale, ctx.tenant.defaultLocale);
    const { paper, day } = await buildPaper(ctx, ref, t, meta, locale, "portal");
    const pdf = Buffer.from(await renderPdf(paper));
    const refKey = paperRefKey(ref);
    await inClinic(ctx, (tx) =>
      tx.patientPaper.upsert({
        where: { tenantId_patientId_refKey: { tenantId: ctx.tenant.id, patientId: patient.id, refKey } },
        create: { id: uuidv7(), tenantId: ctx.tenant.id, patientId: patient.id, refKey, kind: ref.kind, title: paper.title, issuedAt: day, pdf },
        update: { title: paper.title, issuedAt: day, pdf, updatedAt: new Date() },
        select: { id: true },
      }),
    );
    return true;
  } catch (e) {
    logger.warn("papers.portal_copy_failed", { kind: ref.kind, error: e instanceof Error ? e.name : "unknown" });
    return false;
  }
}
