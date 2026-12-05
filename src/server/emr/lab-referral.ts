import "server-only";
import { z } from "zod";
import { labCatalogKeys } from "@/lib/lab-catalog";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic } from "../clinic/context";
import { DomainError } from "../errors";
import { uuidv7 } from "../security/crypto";
import { paidGate, printsAtDesk } from "./print-rules";
import { getEncounter, loadEncounter } from "./record";

/**
 * Referral to the laboratory: the doctor ticks tests on the clinic's lab blank
 * (the DIATEST form, src/lib/lab-catalog.ts) and the patient gets a printed
 * referral. Kept per visit, so it can be printed again (also at the desk once
 * the visit is finished and paid, like every visit paper).
 */

const KEYS = new Set(labCatalogKeys());
const referralSchema = z.object({
  items: z.array(z.string()).max(300).transform((a) => [...new Set(a)].filter((k) => KEYS.has(k))),
  note: z.string().trim().max(1000, "validation.tooLong").default(""),
});

export async function getLabReferral(ctx: ClinicContext, encounterId: string) {
  if (!ctx.permissions.has("emr.read") && !ctx.permissions.has("documents.print")) return null;
  return inClinic(ctx, (tx) => tx.labReferral.findUnique({ where: { encounterId }, select: { items: true, note: true, updatedAt: true } }));
}

/** The treating doctor saves the ticked tests while the visit is open (an empty list removes nothing: it simply prints nothing). */
export async function saveLabReferral(ctx: ClinicContext, encounterId: string, raw: unknown, meta: RequestMeta) {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  const input = referralSchema.parse(raw);
  const { encounter, isOwn } = await getEncounter(ctx, encounterId, meta);
  if (!isOwn) throw new DomainError("errors.notYourPatient");
  if (encounter.status !== "OPEN") throw new DomainError("errors.encounterClosed");
  await inClinic(ctx, async (tx) => {
    const now = new Date();
    const existing = await tx.labReferral.findUnique({ where: { encounterId: encounter.id }, select: { id: true } });
    if (existing) await tx.labReferral.update({ where: { id: existing.id }, data: { items: input.items, note: input.note, updatedAt: now }, select: { id: true } });
    else await tx.labReferral.create({ data: { id: uuidv7(), tenantId: ctx.tenant.id, patientId: encounter.patientId, encounterId: encounter.id, items: input.items, note: input.note, createdById: ctx.principal.user.id }, select: { id: true } });
    await auditClinic(tx, ctx, meta, { action: "lab.referral_saved", entityType: "Encounter", entityId: encounter.id, metadata: { tests: input.items.length } });
  });
  return input.items.length;
}

/** Everything the printed referral shows; the same rules as the other visit papers (doctor: record rules; desk: finished and paid). */
export async function labReferralForPrint(ctx: ClinicContext, encounterId: string, meta: RequestMeta) {
  if (!ctx.permissions.has("emr.read") && !ctx.permissions.has("documents.print")) throw new DomainError("errors.forbidden");
  const desk = await printsAtDesk(ctx, ctx.permissions.has("emr.read"));
  let patientId: string;
  let doctorProfileId: string | null;
  let startedAt: Date;
  if (desk) {
    if (!ctx.permissions.has("documents.print")) throw new DomainError("errors.forbidden");
    const enc = await inClinic(ctx, async (tx) => {
      const e = await loadEncounter(tx, encounterId);
      if (e.status !== "CLOSED") throw new DomainError("errors.deskPrint.notFinished");
      const gate = await paidGate(tx, ctx, e.patientId, e.startedAt);
      if (gate !== "ok") throw new DomainError(`errors.deskPrint.${gate}`);
      return e;
    });
    ({ patientId, doctorProfileId, startedAt } = enc);
  } else {
    const { encounter } = await getEncounter(ctx, encounterId, meta);
    ({ patientId, doctorProfileId, startedAt } = encounter);
  }
  return inClinic(ctx, async (tx) => {
    const referral = await tx.labReferral.findUnique({ where: { encounterId }, select: { items: true, note: true, updatedAt: true } });
    if (!referral) throw new DomainError("errors.notFound");
    const patient = await tx.patient.findUniqueOrThrow({ where: { id: patientId }, select: { lastName: true, firstName: true, middleName: true, birthDate: true, birthYearOnly: true, phone: true, mrn: true } });
    const doctor = doctorProfileId ? await tx.doctorProfile.findUnique({ where: { id: doctorProfileId }, select: { membership: { select: { user: { select: { fullName: true } } } } } }) : null;
    await auditClinic(tx, ctx, meta, { action: desk ? "lab.referral_printed_at_desk" : "lab.referral_printed", entityType: "Encounter", entityId: encounterId });
    return { referral, patient, doctorName: doctor?.membership.user.fullName ?? "", visitDate: startedAt };
  });
}
