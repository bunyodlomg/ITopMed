import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, branchWhere, inClinic, requirePermission } from "../clinic/context";
import { DomainError } from "../errors";
import { addExtraServices, assertActivePatient, loadPricedServices, servicesBilledToday } from "../reception/desk";
import { addDays, localToInstant, todayIn } from "../scheduling/time";
import { mayCancelServices, takeOffService, type CancelTarget } from "./cancel-service";

/** What can be given instead of a service: the clinic's priced services. */
export async function replacementOptions(ctx: ClinicContext): Promise<{ id: string; name: string; priceMinor: string; currency: string }[]> {
  if (!mayCancelServices(ctx)) throw new DomainError("errors.forbidden");
  const rows = await inClinic(ctx, (tx) =>
    tx.service.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null, priceMinor: { gt: 0n } }, select: { id: true, name: true, priceMinor: true, currency: true }, orderBy: { name: "asc" }, take: 2000 }),
  );
  return rows.map((s) => ({ ...s, priceMinor: s.priceMinor.toString() }));
}

/**
 * One service given instead of another: the old one leaves the bill, the new one goes on it at its
 * own price, and what was already paid covers it. A cheaper one leaves money for the patient at the
 * cashier (returnCredit), a dearer one leaves a debt; neither is settled here.
 */
export async function replaceService(ctx: ClinicContext, raw: CancelTarget, newServiceId: string, meta: RequestMeta): Promise<{ patientId: string; owedMinor: bigint; creditMinor: bigint; currency: string }> {
  requirePermission(ctx, "billing.invoice", "billing.charge");
  if (!mayCancelServices(ctx)) throw new DomainError("errors.forbidden");
  if (!z.uuid().safeParse(newServiceId).success) throw new DomainError("errors.noServicesChosen");

  // Everything about the new service that can be refused is checked before the old one is touched.
  const [service] = await loadPricedServices(ctx, [newServiceId]);
  if (!service) throw new DomainError("errors.noServicesChosen");
  const tz = ctx.tenant.timezone;
  const day = todayIn(tz);
  const today = { gte: localToInstant(day, 0, tz), lt: localToInstant(addDays(day, 1), 0, tz) };
  const old = await inClinic(ctx, async (tx) => {
    const line =
      "lineId" in raw
        ? await tx.invoiceLine.findFirst({ where: { id: z.uuid().catch("00000000-0000-0000-0000-000000000000").parse(raw.lineId), invoice: branchWhere(ctx) }, select: { serviceId: true, invoice: { select: { patientId: true, branchId: true, currency: true } } } })
        : null;
    if ("lineId" in raw && !line) throw new DomainError("errors.notFound");
    const patientId = line ? line.invoice.patientId : z.uuid().parse((raw as { patientId: string }).patientId);
    const visit = await tx.appointment.findFirst({ where: { patientId, startsAt: today, status: { notIn: ["CANCELLED", "NO_SHOW"] }, ...branchWhere(ctx) }, orderBy: { startsAt: "desc" }, select: { branchId: true } });
    const branchId = line?.invoice.branchId ?? visit?.branchId;
    if (!branchId) throw new DomainError("errors.notFound");
    return { patientId, branchId, serviceId: line ? line.serviceId : (raw as { serviceId: string }).serviceId, currency: line?.invoice.currency };
  });
  if (old.serviceId === newServiceId || (await servicesBilledToday(ctx, old.patientId)).has(newServiceId)) throw new DomainError("errors.serviceAlreadyOnBill");
  if (old.currency && old.currency !== service.currency) throw new DomainError("errors.currencyMismatch");
  await assertActivePatient(ctx, old.patientId);

  const off = await takeOffService(ctx, raw, meta, { replacedBy: service.name });
  // It was what the patient came for: the new one takes its place in the queue.
  for (const id of off.ownVisits) {
    await inClinic(ctx, async (tx) => {
      await tx.appointment.update({ where: { id }, data: { serviceId: newServiceId }, select: { id: true } });
      await auditClinic(tx, ctx, meta, { action: "appointment.service_replaced", entityType: "Appointment", entityId: id, metadata: { from: off.serviceId, to: newServiceId } });
    });
  }
  // On the visit's own bill when it has none any more; the money that was paid moves onto it.
  await addExtraServices(ctx, { patientId: off.patientId, branchId: old.branchId, appointmentId: off.ownVisits[0] ?? off.appointmentIds[0] ?? "", serviceIds: [newServiceId], payMode: "debt" }, meta);
  return inClinic(ctx, async (tx) => {
    const bills = await tx.invoice.findMany({ where: { patientId: off.patientId, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] }, ...branchWhere(ctx) }, select: { totalMinor: true, paidMinor: true } });
    const sum = (f: (b: (typeof bills)[number]) => bigint) => bills.reduce((s, b) => s + (f(b) > 0n ? f(b) : 0n), 0n);
    return { patientId: off.patientId, owedMinor: sum((b) => b.totalMinor - b.paidMinor), creditMinor: sum((b) => b.paidMinor - b.totalMinor), currency: service.currency };
  });
}
