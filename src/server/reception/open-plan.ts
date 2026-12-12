import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic } from "../clinic/context";
import type { Tx } from "../db";
import { addDays, instantToLocalDate, localToInstant, todayIn } from "../scheduling/time";

/** How long a plan waits for the patient who did not come on the day. */
const PLAN_VALID_DAYS = 180;

/**
 * The plan waiting for this patient: the latest open one, not made today (a plan written this
 * morning is not for this afternoon's check-in). Identifiers only.
 */
export async function openPlanFor(tx: Tx, patientId: string, tz: string) {
  const today = todayIn(tz);
  const plan = await tx.nextVisitPlan.findFirst({
    where: { patientId, status: "OPEN", createdAt: { lt: localToInstant(today, 0, tz), gte: new Date(Date.now() - 400 * 86_400_000) } },
    orderBy: { createdAt: "desc" },
    select: { id: true, encounterId: true, doctorProfileId: true, dueDate: true, serviceIds: true, labItems: true, note: true, createdAt: true },
  });
  if (!plan) return null;
  const due = plan.dueDate ? plan.dueDate.toISOString().slice(0, 10) : instantToLocalDate(plan.createdAt, tz);
  return addDays(due, PLAN_VALID_DAYS) < today ? null : plan;
}

/** The visit took the plan over: it is not offered again, and a return booked for another day falls away. */
export async function takePlan(tx: Tx, ctx: ClinicContext, plan: { id: string; encounterId: string }, appointmentId: string, meta: RequestMeta) {
  const r = await tx.nextVisitPlan.updateMany({ where: { id: plan.id, status: "OPEN" }, data: { status: "USED", usedAppointmentId: appointmentId, updatedAt: new Date() } });
  if (r.count !== 1) return false;
  await auditClinic(tx, ctx, meta, { action: "encounter.next_plan_used", entityType: "Encounter", entityId: plan.encounterId, metadata: { appointmentId } });
  // Came earlier than booked: the later booking of the same return is no longer needed.
  const later = await tx.appointment.findMany({ where: { returnOfEncounterId: plan.encounterId, status: "BOOKED", id: { not: appointmentId } }, select: { id: true } });
  for (const a of later) {
    await tx.appointment.update({ where: { id: a.id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancellationReason: "CLINIC_RESCHEDULE" }, select: { id: true } });
    await tx.notification.updateMany({ where: { tenantId: ctx.tenant.id, subjectId: a.id, status: "PENDING" }, data: { status: "SKIPPED", lastError: "returned_earlier" } });
    await auditClinic(tx, ctx, meta, { action: "appointment.cancelled", entityType: "Appointment", entityId: a.id, metadata: { source: "FOLLOW_UP", returnedEarlier: true } });
  }
  return true;
}
