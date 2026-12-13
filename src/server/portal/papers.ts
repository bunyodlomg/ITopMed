import "server-only";
import { z } from "zod";
import { recordAudit } from "../audit";
import type { RequestMeta } from "../auth/platform-auth";
import { withPortal } from "../db";
import { hashIp } from "../security/crypto";
import type { PatientPrincipal } from "./auth";

/**
 * "My papers": the PDF copies the clinic kept of the papers it printed for this patient (visit
 * paper, prescription, study reports, lab results). Read as `itopmed_portal`: the database returns
 * only the signed-in patient's own rows of their own clinic.
 */
export async function listMyPapers(p: PatientPrincipal) {
  return withPortal({ sessionId: p.sessionId }, (tx) =>
    tx.patientPaper.findMany({ select: { id: true, kind: true, title: true, issuedAt: true }, orderBy: { issuedAt: "desc" }, take: 200 }),
  );
}

/** One paper's PDF, or null when it is not this patient's. Opening it is audited (no content in the event). */
export async function myPaperPdf(p: PatientPrincipal, id: string, meta: RequestMeta): Promise<{ pdf: Uint8Array; issuedAt: Date; kind: string } | null> {
  if (!z.uuid().safeParse(id).success) return null;
  return withPortal({ sessionId: p.sessionId }, async (tx) => {
    const row = await tx.patientPaper.findFirst({ where: { id }, select: { id: true, kind: true, issuedAt: true, pdf: true } });
    if (!row) return null;
    await recordAudit(tx, { tenantId: p.tenant.id, actorType: "PATIENT", actorId: p.accountId, ipHash: hashIp(meta.ip), userAgent: meta.userAgent, action: "portal.paper_opened", entityType: "PatientPaper", entityId: row.id });
    return { pdf: row.pdf, issuedAt: row.issuedAt, kind: row.kind };
  });
}
