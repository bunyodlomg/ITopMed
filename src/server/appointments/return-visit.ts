import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, canUseBranch } from "../clinic/context";
import type { Tx } from "../db";
import { notifyAppointmentBooked, notifyAppointmentCancelled, notifyAppointmentRescheduled } from "../notifications/notifications";
import { addDays, instantToLocalDate, isoWeekday, localDateToDbDate, localToInstant, type LocalDate } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";

/** When the doctor works nowhere that day (no schedule set): the clinic's usual day. */
const DAY_FROM = 8 * 60;
const DAY_TO = 20 * 60;

/**
 * The first free time of the doctor's day, in their working hours (or the clinic's usual day when
 * they have none set): `taken` are the day's booked visits as minutes of the day.
 */
export function firstFreeMinute(blocks: { startMinute: number; endMinute: number }[], taken: { from: number; to: number }[], slot: number): number | null {
  const spans = blocks.length ? [...blocks].sort((a, b) => a.startMinute - b.startMinute) : [{ startMinute: DAY_FROM, endMinute: DAY_TO }];
  for (const b of spans)
    for (let m = b.startMinute; m + slot <= b.endMinute; m += slot) if (!taken.some((x) => x.from < m + slot && m < x.to)) return m;
  return null;
}

export interface ReturnVisit {
  date: LocalDate;
  startsAt: Date;
  /** Where the patient stands among the doctor's visits that day (1, 2, 3 …): the expected turn. */
  turn: number;
}

/** The patient's expected turn with the doctor that day: visits booked at or before this one. */
export async function expectedTurn(tx: Tx, a: { doctorProfileId: string; startsAt: Date }, tz: string): Promise<number> {
  const day = instantToLocalDate(a.startsAt, tz);
  return tx.appointment.count({
    where: {
      doctorProfileId: a.doctorProfileId,
      status: { notIn: ["CANCELLED", "NO_SHOW"] },
      startsAt: { gte: localToInstant(day, 0, tz), lte: a.startsAt },
    },
  });
}

/**
 * The doctor's "come back on …" as a visit booked on that day: the first free time in the
 * doctor's hours, so the desk sees the patient in that day's queue (with the expected turn) and
 * the patient gets the clinic's usual booking message. A changed date moves it, a cleared date
 * cancels it; a visit the desk already took over (checked in, done) is left alone.
 * Runs inside the transaction that saves the date.
 */
export async function syncReturnVisit(
  tx: Tx,
  ctx: ClinicContext,
  e: { id: string; patientId: string; doctorProfileId: string; branchId: string },
  date: LocalDate | null,
  meta: RequestMeta,
): Promise<ReturnVisit | null> {
  const tz = ctx.tenant.timezone;
  const existing = await tx.appointment.findFirst({ where: { returnOfEncounterId: e.id, status: "BOOKED" }, orderBy: { createdAt: "desc" } });
  if (!date) {
    if (existing) {
      await tx.appointment.update({ where: { id: existing.id }, data: { status: "CANCELLED", cancelledAt: new Date(), cancellationReason: "CLINIC_RESCHEDULE" }, select: { id: true } });
      await auditClinic(tx, ctx, meta, { action: "appointment.cancelled", entityType: "Appointment", entityId: existing.id, metadata: { source: "FOLLOW_UP" } });
      await notifyAppointmentCancelled(tx, ctx.tenant.id, existing);
    }
    return null;
  }
  if (existing && instantToLocalDate(existing.startsAt, tz) === date) return { date, startsAt: existing.startsAt, turn: await expectedTurn(tx, existing, tz) };

  const doctor = await tx.doctorProfile.findUnique({ where: { id: e.doctorProfileId }, select: { id: true, defaultSlotMinutes: true, archivedAt: true } });
  if (!doctor || doctor.archivedAt) return null;
  const slot = doctor.defaultSlotMinutes || 20;
  const absent = await tx.scheduleException.findUnique({ where: { doctorProfileId_date: { doctorProfileId: doctor.id, date: localDateToDbDate(date) } } });
  const blocks = absent ? [] : (await tx.workSchedule.findMany({ where: { doctorProfileId: doctor.id, weekday: isoWeekday(date) } })).filter((b) => canUseBranch(ctx, b.branchId));
  const from = localToInstant(date, 0, tz);
  const booked = await tx.appointment.findMany({
    where: { doctorProfileId: doctor.id, status: { notIn: ["CANCELLED", "NO_SHOW"] }, source: { not: "WALK_IN" }, startsAt: { gte: from, lt: localToInstant(addDays(date, 1), 0, tz) }, ...(existing ? { id: { not: existing.id } } : {}) },
    select: { startsAt: true, endsAt: true },
  });
  const minute = (d: Date) => Math.round((d.getTime() - from.getTime()) / 60_000);
  const m = firstFreeMinute(blocks, booked.map((b) => ({ from: minute(b.startsAt), to: minute(b.endsAt) })), slot);
  if (m === null) return null; // the day is full: the date stays on the paper, the desk books by hand
  const startsAt = localToInstant(date, m, tz);
  const endsAt = new Date(startsAt.getTime() + slot * 60_000);
  const block = blocks.find((b) => b.startMinute <= m && m + slot <= b.endMinute);

  if (existing) {
    await tx.appointment.update({ where: { id: existing.id }, data: { startsAt, endsAt, rescheduledAt: new Date(), rescheduleCount: { increment: 1 }, ...(block ? { branchId: block.branchId, roomId: block.roomId } : {}) }, select: { id: true } });
    await auditClinic(tx, ctx, meta, { action: "appointment.rescheduled", entityType: "Appointment", entityId: existing.id, metadata: { source: "FOLLOW_UP" } });
    await notifyAppointmentRescheduled(tx, ctx.tenant.id, { id: existing.id, patientId: e.patientId, startsAt });
  } else {
    const id = uuidv7();
    await tx.appointment.create({
      data: {
        id,
        tenantId: ctx.tenant.id,
        patientId: e.patientId,
        doctorProfileId: doctor.id,
        branchId: block?.branchId ?? e.branchId,
        roomId: block?.roomId,
        startsAt,
        endsAt,
        source: "FOLLOW_UP",
        returnOfEncounterId: e.id,
        createdById: ctx.principal.user.id,
      },
      select: { id: true },
    });
    await auditClinic(tx, ctx, meta, { action: "appointment.booked", entityType: "Appointment", entityId: id, metadata: { source: "FOLLOW_UP" } });
    await notifyAppointmentBooked(tx, ctx.tenant.id, { id, patientId: e.patientId, startsAt });
  }
  return { date, startsAt, turn: await expectedTurn(tx, { doctorProfileId: doctor.id, startsAt }, tz) };
}

/** The return visit booked from this visit, still to come (for the sheet's "booked for …" line). */
export async function returnVisitOf(tx: Tx, encounterId: string, tz: string): Promise<ReturnVisit | null> {
  const a = await tx.appointment.findFirst({ where: { returnOfEncounterId: encounterId, status: { in: ["BOOKED", "CHECKED_IN"] } }, orderBy: { createdAt: "desc" }, select: { doctorProfileId: true, startsAt: true } });
  return a ? { date: instantToLocalDate(a.startsAt, tz), startsAt: a.startsAt, turn: await expectedTurn(tx, a, tz) } : null;
}
