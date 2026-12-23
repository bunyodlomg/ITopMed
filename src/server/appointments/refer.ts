import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { assertBranch, auditClinic, inClinic, requirePermission } from "../clinic/context";
import { sequential, type Tx } from "../db";
import { DomainError } from "../errors";
import { loadEncounter } from "../emr/record";
import { logger } from "../logger";
import { addExtraServices } from "../reception/desk";
import { addDays, localToInstant, todayIn } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { loadDoctor, loadService, nextQueueNumber } from "./appointments";

/**
 * "Send to another doctor" during a visit: the patient gets a number in that doctor's queue of today
 * without going back to the desk. Nothing clinical is written into the queue - the other doctor reads
 * the visit itself. A chosen consultation goes on the bill unpaid, as with any service a doctor adds.
 */
const uuid = z.uuid();

function todayWindow(ctx: ClinicContext) {
  const day = todayIn(ctx.tenant.timezone);
  return { gte: localToInstant(day, 0, ctx.tenant.timezone), lt: localToInstant(addDays(day, 1), 0, ctx.tenant.timezone) };
}

/** The caller's own open visit, or an error. */
async function ownOpenVisit(tx: Tx, ctx: ClinicContext, encounterId: string) {
  const e = await loadEncounter(tx, encounterId);
  const own = await tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { id: true } });
  if (!own || own.id !== e.doctorProfileId) throw new DomainError("errors.notYourPatient");
  if (e.status !== "OPEN") throw new DomainError("errors.encounterClosed");
  assertBranch(ctx, e.branchId);
  return e;
}

/** The doctors a patient can be sent to, their priced consultations and how many already wait for them today. */
export async function referOptions(ctx: ClinicContext, encounterId: string) {
  requirePermission(ctx, "emr.write");
  return inClinic(ctx, async (tx) => {
    const e = await ownOpenVisit(tx, ctx, encounterId);
    const [patient, doctors, waiting, consultations] = await sequential([
      tx.patient.findUniqueOrThrow({ where: { id: e.patientId }, select: { id: true, mrn: true, lastName: true, firstName: true, middleName: true } }),
      tx.doctorProfile.findMany({
        where: { tenantId: ctx.tenant.id, archivedAt: null, id: { not: e.doctorProfileId ?? undefined }, membership: { tenantId: ctx.tenant.id, status: "ACTIVE", OR: [{ allBranches: true }, { branches: { some: { branchId: e.branchId } } }] } },
        select: { id: true, specialty: true, cabinet: true, services: { select: { serviceId: true } }, membership: { select: { user: { select: { fullName: true } } } } },
      }),
      tx.appointment.groupBy({ by: ["doctorProfileId"], where: { tenantId: ctx.tenant.id, branchId: e.branchId, status: "CHECKED_IN", startsAt: todayWindow(ctx) }, _count: { _all: true } }),
      tx.service.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null, kind: "CONSULTATION", priceMinor: { gt: 0n } }, select: { id: true, name: true, priceMinor: true, currency: true }, orderBy: { name: "asc" } }),
    ] as const);
    const count = new Map(waiting.map((w) => [w.doctorProfileId, w._count._all]));
    return {
      patient,
      doctors: doctors
        .map((d) => {
          const does = new Set(d.services.map((x) => x.serviceId));
          return {
            id: d.id,
            name: d.membership.user.fullName,
            specialty: d.specialty,
            cabinet: d.cabinet,
            waiting: count.get(d.id) ?? 0,
            // Only services this doctor is known to give: a price must never be guessed.
            services: consultations.filter((c) => does.has(c.id)),
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
    };
  });
}

const referSchema = z.object({
  /** "<doctor>" or "<doctor>:<service>". */
  target: z.string().regex(/^[0-9a-f-]{36}(:[0-9a-f-]{36})?$/, "validation.required"),
});

export interface Referral {
  appointmentId: string;
  queueNumber: number;
  /** "billed": the consultation is on the bill; "desk": the desk has to add it; "none": no service was chosen. */
  bill: "billed" | "desk" | "none";
}

export async function referPatient(ctx: ClinicContext, encounterId: string, raw: unknown, meta: RequestMeta): Promise<Referral> {
  requirePermission(ctx, "emr.write");
  const [doctorId, serviceId] = referSchema.parse(raw).target.split(":") as [string, string | undefined];
  if (!uuid.safeParse(doctorId).success || (serviceId && !uuid.safeParse(serviceId).success)) throw new DomainError("errors.invalidInput");
  const made = await inClinic(ctx, async (tx) => {
    const e = await ownOpenVisit(tx, ctx, encounterId);
    if (doctorId === e.doctorProfileId) throw new DomainError("errors.referToSelf");
    const patient = await tx.patient.findUnique({ where: { id: e.patientId }, select: { status: true } });
    if (patient?.status !== "ACTIVE") throw new DomainError("errors.notFound");
    const doctor = await loadDoctor(tx, ctx, doctorId);
    const service = await loadService(tx, serviceId, doctor);
    // Two clicks at once give one place in the queue.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`refer:${e.patientId}:${doctor.id}`}, 0))`;
    const today = await tx.appointment.findMany({
      where: { tenantId: ctx.tenant.id, patientId: e.patientId, doctorProfileId: doctor.id, status: { in: ["BOOKED", "CHECKED_IN", "IN_PROGRESS"] }, startsAt: todayWindow(ctx) },
      orderBy: { startsAt: "asc" },
      select: { id: true, status: true, serviceId: true, branchId: true },
    });
    if (today.some((a) => a.status !== "BOOKED")) throw new DomainError("errors.alreadyInQueue");
    const now = new Date();
    // Booked with that doctor later today: that booking is used, so it is not left over as a no-show.
    const booking = today.find((a) => a.branchId === e.branchId);
    const queueNumber = await nextQueueNumber(tx, ctx, e.branchId, now);
    const id = booking?.id ?? uuidv7();
    if (booking) {
      await tx.appointment.update({ where: { id }, data: { status: "CHECKED_IN", checkedInAt: now, queueNumber, referredFromEncounterId: e.id, ...(service && !booking.serviceId ? { serviceId: service.id } : {}) }, select: { id: true } });
    } else {
      await tx.appointment.create({
        data: {
          id,
          tenantId: ctx.tenant.id,
          patientId: e.patientId,
          doctorProfileId: doctor.id,
          branchId: e.branchId,
          serviceId: service?.id,
          startsAt: now,
          endsAt: new Date(now.getTime() + (service?.durationMinutes ?? doctor.defaultSlotMinutes) * 60_000),
          status: "CHECKED_IN",
          source: "WALK_IN",
          queueNumber,
          checkedInAt: now,
          referredFromEncounterId: e.id,
          createdById: ctx.principal.user.id,
        },
        select: { id: true },
      });
    }
    await auditClinic(tx, ctx, meta, { action: "appointment.referred", entityType: "Appointment", entityId: id, metadata: { queueNumber, encounterId: e.id } });
    return { id, queueNumber, patientId: e.patientId, branchId: e.branchId };
  });

  let bill: Referral["bill"] = "none";
  if (serviceId) {
    bill = "desk";
    if (ctx.permissions.has("billing.charge") || ctx.permissions.has("billing.invoice")) {
      // The patient already stands in the queue: a bill that cannot be made is said, not hidden.
      try {
        await addExtraServices(ctx, { patientId: made.patientId, branchId: made.branchId, appointmentId: made.id, serviceIds: [serviceId], payMode: "debt" }, meta);
        bill = "billed";
      } catch (e) {
        if (!(e instanceof DomainError)) throw e;
        logger.warn("referral.not_billed", { appointmentId: made.id, code: e.code });
      }
    }
  }
  return { appointmentId: made.id, queueNumber: made.queueNumber, bill };
}

/** Where the patients of these visits were sent: visit → doctors with their queue numbers. */
export async function referralsOf(ctx: ClinicContext, encounterId: string) {
  requirePermission(ctx, "emr.read");
  if (!uuid.safeParse(encounterId).success) return [];
  const rows = await inClinic(ctx, (tx) =>
    tx.appointment.findMany({
      where: { tenantId: ctx.tenant.id, referredFromEncounterId: encounterId, status: { not: "CANCELLED" } },
      orderBy: { createdAt: "asc" },
      select: { id: true, queueNumber: true, status: true, doctor: { select: { membership: { select: { user: { select: { fullName: true } } } } } } },
    }),
  );
  return rows.map((r) => ({ id: r.id, queueNumber: r.queueNumber, status: r.status, doctor: r.doctor.membership.user.fullName }));
}

/** Who sent each of these appointments' patients: appointment → doctor's name. */
export async function sentBy(ctx: ClinicContext, rows: { id: string; referredFromEncounterId: string | null }[]): Promise<Map<string, string>> {
  requirePermission(ctx, "appointments.read", "appointments.manage", "queue.manage");
  const from = [...new Set(rows.flatMap((r) => (r.referredFromEncounterId ? [r.referredFromEncounterId] : [])))];
  if (!from.length) return new Map();
  const visits = await inClinic(ctx, (tx) => tx.encounter.findMany({ where: { tenantId: ctx.tenant.id, id: { in: from } }, select: { id: true, doctor: { select: { membership: { select: { user: { select: { fullName: true } } } } } } } }));
  const names = new Map(visits.map((v) => [v.id, v.doctor?.membership.user.fullName]));
  return new Map(rows.flatMap((r) => (r.referredFromEncounterId && names.get(r.referredFromEncounterId) ? [[r.id, names.get(r.referredFromEncounterId)!] as const] : [])));
}
