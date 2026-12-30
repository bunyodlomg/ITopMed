import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { inClinic } from "../clinic/context";
import { startVisit } from "../emr/record";
import { visitTasksFor } from "../emr/visit-tasks";
import { DomainError } from "../errors";
import type { DuplicateCandidate } from "../patients/patients";
import { addDays, localToInstant, todayIn } from "../scheduling/time";
import { addExtraServices, assertActivePatient, deskCheckIn, loadPricedServices, servicesBilledToday } from "./desk";

/**
 * A patient who walked straight into the doctor's room: the doctor finds or
 * registers them, ticks what is to be done (echo, ECG, the consultation) and the
 * visit starts at once. The services go on the bill unpaid, so the patient owes
 * them at the cashier like any other; the rest of the day runs as usual.
 */

const intakeSchema = z.object({
  patientId: z.union([z.literal("").transform(() => undefined), z.uuid()]).optional(),
  branchId: z.union([z.literal("").transform(() => undefined), z.uuid()]).optional(),
  serviceIds: z.array(z.uuid()).max(50).default([]),
});

export type IntakeResult = { ok: true; encounterId: string; appointmentId: string; target: string } | { ok: false; duplicates: DuplicateCandidate[]; blocking: boolean };

/** Where the doctor may receive: the main branch first. */
export async function intakeBranches(ctx: ClinicContext) {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  return inClinic(ctx, (tx) =>
    tx.branch.findMany({
      where: { tenantId: ctx.tenant.id, archivedAt: null, ...(ctx.branchIds ? { id: { in: ctx.branchIds } } : {}) },
      select: { id: true, name: true, isMain: true },
      orderBy: [{ isMain: "desc" }, { name: "asc" }],
    }),
  );
}

/**
 * What opens first after the services are chosen: the only study among them (its
 * own form); with a consultation or several studies, the visit, where each is a button.
 */
export async function firstTarget(ctx: ClinicContext, appointmentId: string, serviceIds: string[]): Promise<string> {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  if (new Set(serviceIds).size !== 1) return "visit";
  const a = await inClinic(ctx, (tx) => tx.appointment.findFirst({ where: { id: appointmentId, tenantId: ctx.tenant.id }, select: { id: true, patientId: true, serviceId: true, status: true, patient: { select: { sex: true } } } }));
  if (!a) throw new DomainError("errors.notFound");
  const tasks = (await visitTasksFor(ctx, [{ appointmentId: a.id, patientId: a.patientId, sex: a.patient.sex, serviceId: a.serviceId, status: a.status }])).get(a.id) ?? [];
  return tasks.find((x) => x.serviceId === serviceIds[0])?.target ?? "visit";
}

export async function doctorIntake(ctx: ClinicContext, raw: Record<string, unknown>, meta: RequestMeta): Promise<IntakeResult> {
  if (!ctx.permissions.has("emr.write")) throw new DomainError("errors.forbidden");
  const input = intakeSchema.parse(raw);
  const own = await inClinic(ctx, (tx) => tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { id: true, archivedAt: true, services: { select: { serviceId: true } } } }));
  if (!own || own.archivedAt) throw new DomainError("errors.doctorUnavailable");
  const branches = await intakeBranches(ctx);
  const branchId = input.branchId ?? branches[0]?.id;
  if (!branchId || !branches.some((b) => b.id === branchId)) throw new DomainError("errors.branchScope");

  // A doctor holds neither permission in general: here they are lent for one thing only, a patient
  // of today in the doctor's own queue. Everything else (prices, duplicates, audit) is the desk's own code.
  const desk: ClinicContext = { ...ctx, permissions: new Set([...ctx.permissions, "patients.create", "queue.manage"]) };

  let toBill = input.serviceIds;
  let appointmentId: string | null = null;
  if (input.patientId) {
    const patientId = input.patientId;
    await assertActivePatient(ctx, patientId);
    // On today's bill already (the desk's, or this doctor's own second press): not charged twice.
    if (toBill.length) {
      const billed = await servicesBilledToday(ctx, patientId);
      toBill = toBill.filter((id) => !billed.has(id));
    }
    // Waiting for this doctor or in the room now: the same visit goes on. A finished one stays finished.
    const tz = ctx.tenant.timezone;
    const day = todayIn(tz);
    const here = await inClinic(ctx, (tx) =>
      tx.appointment.findFirst({
        where: { tenantId: ctx.tenant.id, patientId, doctorProfileId: own.id, status: { in: ["CHECKED_IN", "IN_PROGRESS"] }, startsAt: { gte: localToInstant(day, 0, tz), lt: localToInstant(addDays(day, 1), 0, tz) } },
        orderBy: { startsAt: "desc" },
        select: { id: true, branchId: true },
      }),
    );
    if (here) {
      appointmentId = here.id;
      if (toBill.length) await addExtraServices(ctx, { patientId, branchId: here.branchId, appointmentId: here.id, serviceIds: toBill, payMode: "debt" }, meta);
    }
  }
  if (!appointmentId) {
    // Refused prices are found before anyone is registered.
    await loadPricedServices(ctx, toBill);
    // The visit itself carries a service of the doctor's own list only; one outside it (an echo at a
    // consulting doctor's) is put on the bill beside the visit.
    const main = toBill.find((id) => !own.services.length || own.services.some((x) => x.serviceId === id));
    const withVisit = main ? [main, ...toBill.filter((id) => id !== main)] : [];
    const r = await deskCheckIn(desk, { ...raw, patientId: input.patientId ?? "", serviceIds: withVisit, branchId, doctorProfileId: own.id, payMode: "debt", freeVisit: false, adminNote: "" }, meta);
    if (!r.ok) return r;
    appointmentId = r.appointmentId;
    if (!main && toBill.length) await addExtraServices(ctx, { patientId: r.patientId, branchId, appointmentId, serviceIds: toBill, payMode: "debt" }, meta);
  }
  const encounterId = await startVisit(ctx, appointmentId, meta);
  return { ok: true, encounterId, appointmentId, target: await firstTarget(ctx, appointmentId, input.serviceIds) };
}
