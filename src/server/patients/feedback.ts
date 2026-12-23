import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import type { Permission } from "../authz/permissions";
import { auditClinic, inClinic, requirePermission } from "../clinic/context";
import { sequential } from "../db";
import { uuidv7 } from "../security/crypto";
import { DomainError } from "../tenancy/provisioning";
import { patientByMrn } from "./patients";

/**
 * What patients say about the clinic. The desk writes it down (1–5 and their
 * words); 3 or less stays open until the clinic's management answers it.
 */
export const FEEDBACK_WRITERS: Permission[] = ["queue.manage", "appointments.manage", "clinic.settings.read"];
const MANAGERS: Permission[] = ["clinic.settings.read"];
const GOOD = 4;

export const feedbackSchema = z
  .object({
    mrn: z.string().trim().max(20, "validation.tooLong").default(""),
    rating: z.coerce.number({ error: "validation.required" }).int().min(1, "validation.required").max(5, "validation.range"),
    text: z.string().trim().max(2000, "validation.tooLong").default(""),
  })
  .refine((v) => v.rating >= GOOD || v.text.length >= 3, { message: "validation.required", path: ["text"] });

export async function addFeedback(ctx: ClinicContext, raw: unknown, meta: RequestMeta) {
  requirePermission(ctx, ...FEEDBACK_WRITERS);
  const input = feedbackSchema.parse(raw);
  const id = uuidv7();
  await inClinic(ctx, async (tx) => {
    const patient = input.mrn ? await patientByMrn(tx, ctx, input.mrn) : null;
    const done = input.rating >= GOOD;
    await tx.patientFeedback.create({
      data: { id, tenantId: ctx.tenant.id, patientId: patient?.id, rating: input.rating, text: input.text || null, createdById: ctx.principal.user.id, ...(done ? { closedAt: new Date() } : {}) },
    });
    // The words themselves never go into the audit trail.
    await auditClinic(tx, ctx, meta, { action: "feedback.recorded", entityType: "PatientFeedback", entityId: id, metadata: { rating: input.rating } });
  });
  return id;
}

export async function closeFeedback(ctx: ClinicContext, id: string, answer: string, meta: RequestMeta) {
  requirePermission(ctx, ...MANAGERS);
  const { answer: text } = z.object({ answer: z.string().trim().min(3, "validation.required").max(2000, "validation.tooLong") }).parse({ answer });
  await inClinic(ctx, async (tx) => {
    const r = await tx.patientFeedback.updateMany({ where: { id: z.uuid().parse(id), tenantId: ctx.tenant.id, closedAt: null }, data: { answer: text, closedAt: new Date(), closedById: ctx.principal.user.id } });
    if (r.count !== 1) throw new DomainError("errors.notFound");
    await auditClinic(tx, ctx, meta, { action: "feedback.closed", entityType: "PatientFeedback", entityId: id });
  });
}

export async function listFeedback(ctx: ClinicContext) {
  requirePermission(ctx, ...FEEDBACK_WRITERS);
  const since = new Date(Date.now() - 90 * 86_400_000);
  return inClinic(ctx, async (tx) => {
    const select = { patient: { select: { id: true, mrn: true, lastName: true, firstName: true, middleName: true, phone: true } } } as const;
    const [open, closed, stats] = await sequential([
      tx.patientFeedback.findMany({ where: { tenantId: ctx.tenant.id, closedAt: null }, include: select, orderBy: { createdAt: "asc" }, take: 200 }),
      tx.patientFeedback.findMany({ where: { tenantId: ctx.tenant.id, closedAt: { not: null } }, include: select, orderBy: { createdAt: "desc" }, take: 50 }),
      tx.patientFeedback.aggregate({ where: { tenantId: ctx.tenant.id, createdAt: { gte: since } }, _avg: { rating: true }, _count: true }),
    ] as const);
    return { open, closed, average: stats._avg.rating, count: stats._count, canClose: MANAGERS.some((p) => ctx.permissions.has(p)) };
  });
}
