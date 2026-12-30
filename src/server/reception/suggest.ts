import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import { inClinic, requirePermission } from "../clinic/context";
import { sequential } from "../db";
import { openPlanFor } from "./open-plan";

export interface DeskSuggestions {
  /** Services of the patient's latest billed visit (for "same as last time"). */
  last: { serviceIds: string[]; at: Date } | null;
  /** The doctor the patient saw last. */
  lastDoctorId: string | null;
  /** The clinic's most chosen services of the last 30 days, most chosen first. */
  popular: string[];
  /** What the doctor planned for this return visit: ticked for the desk (services only; the tests to bring are named for the patient). */
  plan: { serviceIds: string[]; doctorProfileId: string; labItems: string[]; dueDate: Date | null; madeAt: Date } | null;
  /** Which doctors provide which service (to pick the doctor from the ticked services). */
  providers: Record<string, string[]>;
}

/**
 * What the front desk can be offered before typing anything: the patient's last
 * visit (services and doctor), the clinic's usual services, and who provides
 * each service. Identifiers only; no clinical content.
 */
export async function deskSuggestions(ctx: ClinicContext, patientId: string | null): Promise<DeskSuggestions> {
  requirePermission(ctx, "queue.manage");
  const since = new Date(Date.now() - 30 * 86_400_000);
  return inClinic(ctx, async (tx) => {
    const [popular, links] = await sequential([
      tx.invoiceLine.groupBy({ by: ["serviceId"], where: { tenantId: ctx.tenant.id, createdAt: { gte: since }, serviceId: { not: null }, invoice: { createdAt: { gte: since }, status: { not: "VOID" } } }, _count: { _all: true }, orderBy: { _count: { serviceId: "desc" } }, take: 8 }),
      tx.doctorService.findMany({ select: { serviceId: true, doctorProfileId: true } }),
    ]);
    const providers: Record<string, string[]> = {};
    for (const l of links) (providers[l.serviceId] ??= []).push(l.doctorProfileId);
    let last: DeskSuggestions["last"] = null;
    let lastDoctorId: string | null = null;
    let plan: DeskSuggestions["plan"] = null;
    if (patientId) {
      const inv = await tx.invoice.findFirst({ where: { patientId, status: { not: "VOID" } }, orderBy: { createdAt: "desc" }, select: { createdAt: true, lines: { select: { serviceId: true } } } });
      const ids = [...new Set((inv?.lines ?? []).map((l) => l.serviceId).filter((x): x is string => !!x))];
      if (inv && ids.length) last = { serviceIds: ids, at: inv.createdAt };
      const appt = await tx.appointment.findFirst({ where: { patientId, status: { in: ["COMPLETED", "IN_PROGRESS", "CHECKED_IN"] } }, orderBy: { startsAt: "desc" }, select: { doctorProfileId: true } });
      lastDoctorId = appt?.doctorProfileId ?? null;
      const open = await openPlanFor(tx, patientId, ctx.tenant.timezone);
      if (open) plan = { serviceIds: open.serviceIds, doctorProfileId: open.doctorProfileId, labItems: open.labItems, dueDate: open.dueDate, madeAt: open.createdAt };
    }
    return { last, lastDoctorId, plan, popular: popular.map((p) => p.serviceId!).filter(Boolean), providers };
  });
}
