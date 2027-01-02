import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import { inClinic, requirePermission } from "../clinic/context";
import { sequential } from "../db";
import { freeVisitPatientIds, seesFreeVisits } from "../billing/rules";
import { addDays, localToInstant, todayIn } from "../scheduling/time";

/**
 * What the front desk and the doctor need to recognise a patient at a glance,
 * without clinical content: how many visits, the last one (date, doctor,
 * service), whether the patient is in today's queue, and the next booking.
 */
export interface PatientVisitSummary {
  visits: number;
  last: { at: Date; doctor: string; service: string | null } | null;
  /** Visits before today and the latest of them: "first visit" vs "returning" for today's patient. */
  earlier: number;
  lastEarlier: { at: Date; doctor: string; service: string | null } | null;
  today: boolean;
  next: { at: Date; doctor: string } | null;
  /** Today's counted visits, newest first (for historyBefore). */
  todays: { at: Date; doctor: string; service: string | null }[];
  /** Papers from before the program (the doctor's Word archive), how many and the latest day: such a patient is not a first-timer. */
  papers: { count: number; last: Date } | null;
}

/**
 * The visits before one particular appointment: the ones before today plus the
 * ones earlier today, so a patient seen this morning and back this afternoon is
 * "returning", not "first visit".
 */
export function historyBefore(s: PatientVisitSummary | undefined, startsAt: Date): { earlier: number; lastEarlier: PatientVisitSummary["lastEarlier"] } {
  if (!s) return { earlier: 0, lastEarlier: null };
  const sameDay = s.todays.filter((v) => v.at < startsAt);
  return { earlier: s.earlier + sameDay.length, lastEarlier: sameDay[0] ?? s.lastEarlier };
}

const COUNTED = ["CHECKED_IN", "IN_PROGRESS", "COMPLETED"] as const;

export async function patientVisitSummaries(ctx: ClinicContext, patientIds: string[]): Promise<Map<string, PatientVisitSummary>> {
  requirePermission(ctx, "patients.read");
  const out = new Map<string, PatientVisitSummary>();
  const ids = [...new Set(patientIds)].slice(0, 200);
  if (!ids.length) return out;
  const tz = ctx.tenant.timezone;
  const day = todayIn(tz);
  const from = localToInstant(day, 0, tz);
  const to = localToInstant(addDays(day, 1), 0, tz);
  const [rows, papers] = await inClinic(ctx, (tx) => sequential([
    tx.appointment.findMany({
      where: { tenantId: ctx.tenant.id, patientId: { in: ids }, status: { not: "CANCELLED" } },
      select: { patientId: true, startsAt: true, status: true, service: { select: { name: true } }, doctor: { select: { membership: { select: { user: { select: { fullName: true } } } } } } },
      orderBy: { startsAt: "desc" },
    }),
    tx.importedPaper.groupBy({ by: ["patientId"], where: { tenantId: ctx.tenant.id, patientId: { in: ids } }, _count: { _all: true }, _max: { paperDate: true } }),
  ] as const));
  for (const id of ids) out.set(id, { visits: 0, last: null, earlier: 0, lastEarlier: null, today: false, next: null, todays: [], papers: null });
  for (const p of papers) if (p._max.paperDate) out.get(p.patientId)!.papers = { count: p._count._all, last: p._max.paperDate };
  const now = new Date();
  for (const a of rows) {
    const s = out.get(a.patientId)!;
    const doctor = a.doctor.membership.user.fullName;
    if (a.startsAt >= from && a.startsAt < to) s.today = true;
    if ((COUNTED as readonly string[]).includes(a.status)) {
      s.visits++;
      if (!s.last) s.last = { at: a.startsAt, doctor, service: a.service?.name ?? null };
      if (a.startsAt >= from && a.startsAt < to) s.todays.push({ at: a.startsAt, doctor, service: a.service?.name ?? null });
      if (a.startsAt < from) {
        s.earlier++;
        if (!s.lastEarlier) s.lastEarlier = { at: a.startsAt, doctor, service: a.service?.name ?? null };
      }
    } else if (a.status === "BOOKED" && a.startsAt > now) {
      // Rows are newest first: the last one seen is the nearest future booking.
      s.next = { at: a.startsAt, doctor };
    }
  }
  return out;
}

export type PatientListFilter = "mine" | "recent" | "today" | "free" | "debt" | "new";

const listSelect = { id: true, mrn: true, lastName: true, firstName: true, middleName: true, birthDate: true, birthYearOnly: true, sex: true, phone: true, status: true, createdAt: true } as const;

/**
 * The patient list without a search: the latest registrations, today's patients,
 * patients with an unpaid bill (only for people who see bills), those whose return visit is free now, new this month,
 * or "mine": the patients the signed-in doctor has seen (in the program, or on a paper of their own
 * Word archive), the latest visit first. A patient with a paper from before this month is not "new".
 */
export async function listPatients(ctx: ClinicContext, filter: PatientListFilter, take = 50) {
  requirePermission(ctx, "patients.read");
  const tz = ctx.tenant.timezone;
  const day = todayIn(tz);
  const base = { tenantId: ctx.tenant.id, status: { not: "MERGED" as const } };
  return inClinic(ctx, async (tx) => {
    if (filter === "mine") {
      const own = await tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { id: true } });
      if (!own) return [];
      // Grouped by PostgreSQL: Prisma's `distinct` would load every visit the doctor ever had.
      const seen = await tx.$queryRaw<{ patientId: string }[]>`
        SELECT "patientId" FROM (
          SELECT "patientId", max("startedAt") AS at FROM "Encounter" WHERE "tenantId" = ${ctx.tenant.id}::uuid AND "doctorProfileId" = ${own.id}::uuid GROUP BY "patientId"
          UNION ALL
          SELECT "patientId", max("paperDate") AS at FROM "ImportedPaper" WHERE "tenantId" = ${ctx.tenant.id}::uuid AND "createdById" = ${ctx.principal.user.id}::uuid GROUP BY "patientId"
        ) s GROUP BY "patientId" ORDER BY max(at) DESC, "patientId" LIMIT ${take}`;
      const order = new Map(seen.map((e, i) => [e.patientId, i]));
      const rows = await tx.patient.findMany({ where: { ...base, id: { in: [...order.keys()] } }, select: listSelect });
      return rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    }
    if (filter === "today") {
      return tx.patient.findMany({
        where: { ...base, appointments: { some: { tenantId: ctx.tenant.id, status: { not: "CANCELLED" }, startsAt: { gte: localToInstant(day, 0, tz), lt: localToInstant(addDays(day, 1), 0, tz) } } } },
        select: listSelect,
        orderBy: [{ lastName: "asc" }, { firstName: "asc" }],
        take,
      });
    }
    if (filter === "free") {
      if (!seesFreeVisits(ctx)) return [];
      // The latest payment first: the most days left.
      const order = new Map((await freeVisitPatientIds(tx, ctx, take)).map((id, i) => [id, i]));
      const rows = await tx.patient.findMany({ where: { ...base, id: { in: [...order.keys()] } }, select: listSelect });
      return rows.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
    }
    if (filter === "debt" && (ctx.permissions.has("billing.read") || ctx.permissions.has("billing.charge"))) {
      const owing = await tx.$queryRaw<{ patientId: string }[]>`
        SELECT DISTINCT "patientId" FROM "Invoice" WHERE "tenantId" = ${ctx.tenant.id}::uuid AND status IN ('ISSUED', 'PARTIALLY_PAID') LIMIT 500`;
      return tx.patient.findMany({ where: { ...base, id: { in: owing.map((o) => o.patientId) } }, select: listSelect, orderBy: [{ lastName: "asc" }, { firstName: "asc" }], take });
    }
    if (filter === "new") {
      const monthStart = `${day.slice(0, 8)}01` as typeof day;
      const from = localToInstant(monthStart, 0, tz);
      return tx.patient.findMany({ where: { ...base, createdAt: { gte: from }, importedPapers: { none: { tenantId: ctx.tenant.id, paperDate: { lt: from } } } }, select: listSelect, orderBy: { createdAt: "desc" }, take });
    }
    return tx.patient.findMany({ where: base, select: listSelect, orderBy: { createdAt: "desc" }, take });
  });
}

/** Whole years between the birth date and today (in the clinic's time zone). */
export function ageOn(birthDate: Date, today: string): number {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  const by = birthDate.getUTCFullYear();
  const bm = birthDate.getUTCMonth() + 1;
  const bd = birthDate.getUTCDate();
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}
