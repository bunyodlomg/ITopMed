import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { inClinic, requirePermission } from "../clinic/context";
import { saveTemplate } from "../clinic/templates";
import { planLineText } from "@/lib/plan-number";
import { schemeLines } from "@/lib/rx-scheme";

/**
 * "Save as template" on the visit sheet. A sheet with a diagnosis or medicines becomes a treatment
 * template (diagnosis + this visit's medicines + recommendations; nothing about the patient), a plain
 * page of text stays a note template. Under a name this doctor has already used, their template is
 * brought up to date instead of a second one appearing beside it.
 */
export async function saveVisitAsTemplate(ctx: ClinicContext, encounterId: string, name: string, sheet: { dxPrimary: string; dxSecondary: string; dxComplication: string; plan: string }, meta: RequestMeta): Promise<"treatment" | "note"> {
  requirePermission(ctx, "clinic.settings.manage", "emr.write");
  const me = ctx.principal.user.id;
  const { meds, old, specialty } = await inClinic(ctx, async (tx) => ({
    meds: await tx.prescription.findMany({ where: { tenantId: ctx.tenant.id, encounterId, prescribedById: me, status: "ACTIVE" }, orderBy: { id: "asc" } }),
    old: await tx.clinicTemplate.findFirst({ where: { tenantId: ctx.tenant.id, kind: "PRESCRIPTION", archivedAt: null, createdById: me, name: name.trim() }, select: { id: true, specialty: true, serviceId: true } }),
    specialty: (await tx.encounter.findUnique({ where: { id: encounterId }, select: { doctor: { select: { specialty: true } } } }))?.doctor.specialty ?? "",
  }));
  if (!meds.length && !sheet.dxPrimary.trim()) {
    await saveTemplate(ctx, null, { kind: "NOTE", name, note: { complaints: "", history: "", examination: "", assessment: "", plan: sheet.plan } }, meta);
    return "note";
  }
  const cell = (v: string | null) => (v ?? "").replace(/\s*[|\r\n]+\s*/g, ", ").trim();
  const items = meds.map((m) => ({ drug: cell(m.drug), inn: cell(m.inn), dose: cell(m.dose), frequency: cell(m.frequency), times: cell(m.times), durationDays: m.durationDays ? String(m.durationDays) : "", instructions: cell(m.instructions), route: cell(m.route) }));
  await saveTemplate(
    ctx,
    old?.id ?? null,
    {
      kind: "PRESCRIPTION",
      name,
      specialty: old ? (old.specialty ?? "") : specialty,
      serviceId: old?.serviceId ?? "",
      dxPrimary: sheet.dxPrimary,
      dxSecondary: sheet.dxSecondary,
      dxComplication: sheet.dxComplication,
      // The page numbers its lines on after the medicines: the template keeps the bare lines.
      plan: sheet.plan.split("\n").map(planLineText).filter(Boolean).join("\n"),
      schemeText: schemeLines({ items }),
    },
    meta,
  );
  return "treatment";
}
