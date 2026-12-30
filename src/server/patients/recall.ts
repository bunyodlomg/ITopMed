import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic, requirePermission } from "../clinic/context";
import { DomainError } from "../errors";
import { inviteReach, queueInvites } from "../notifications/notifications";
import { Prisma } from "@/generated/prisma/client";
import { todayIn } from "../scheduling/time";

/**
 * Whom to call back: ready lists for the desk. Contacts, dates and debt only,
 * no clinical content. Patients who died in the clinic's care are never listed,
 * nor those who already have a booking ahead (except birthdays and debts).
 */
export const RECALL_LISTS = ["absent", "no_show", "no_visit", "birthday", "debt"] as const;
export type RecallList = (typeof RECALL_LISTS)[number];
export const ABSENT_DAYS = 180;
const TAKE = 200;

export interface RecallRow {
  id: string;
  mrn: string;
  lastName: string;
  firstName: string;
  middleName: string | null;
  phone: string | null;
  birthDate: Date;
  birthYearOnly: boolean;
  lastVisit: Date | null;
  noShows: number;
  debtMinor: bigint | null;
}

export async function recallList(ctx: ClinicContext, list: RecallList): Promise<{ rows: RecallRow[]; total: number }> {
  requirePermission(ctx, "queue.manage", "appointments.manage");
  if (list === "debt") requirePermission(ctx, "billing.read");
  const t = Prisma.sql`${ctx.tenant.id}::uuid`;
  const today = todayIn(ctx.tenant.timezone);
  const now = Prisma.sql`(now() AT TIME ZONE 'UTC')`;
  const scoped = ctx.branchIds;
  const free = Prisma.sql`NOT coalesce(v.booked, false)`;
  const last = Prisma.sql`coalesce(v.last, CASE WHEN p.phone IS NOT NULL THEN w.last END)`;
  const [where, order] = {
    // The last visit may be on a paper from before the program; without a phone there is nobody to call.
    absent: [Prisma.sql`${last} < ${now} - make_interval(days => ${ABSENT_DAYS}::int) AND ${free}`, Prisma.sql`${last} DESC`],
    no_show: [Prisma.sql`v.missed >= 2 AND ${free}`, Prisma.sql`v.missed DESC, v.last DESC NULLS LAST`],
    no_visit: [Prisma.sql`v.last IS NULL AND w.last IS NULL AND p."createdAt" > ${now} - interval '365 days' AND ${free}`, Prisma.sql`p."createdAt" DESC`],
    // Only patients whose real birthday is known; the days still ahead this month come first.
    birthday: [
      Prisma.sql`NOT p."birthYearOnly" AND extract(month FROM p."birthDate") = extract(month FROM ${today}::date)`,
      Prisma.sql`(extract(day FROM p."birthDate") < extract(day FROM ${today}::date)), extract(day FROM p."birthDate"), p."lastName"`,
    ],
    debt: [Prisma.sql`d.owed > 0`, Prisma.sql`d.owed DESC`],
  }[list] as [Prisma.Sql, Prisma.Sql];
  const seesMoney = ctx.permissions.has("billing.read");
  const rows = await inClinic(ctx, (tx) =>
    tx.$queryRaw<(RecallRow & { total: number })[]>`
      WITH v AS MATERIALIZED (
        SELECT "patientId", max("startsAt") FILTER (WHERE status = 'COMPLETED') AS last,
          count(*) FILTER (WHERE status = 'NO_SHOW' AND "startsAt" > ${now} - interval '365 days')::int AS missed,
          bool_or("startsAt" > ${now} AND status NOT IN ('CANCELLED', 'NO_SHOW', 'COMPLETED')) AS booked
        FROM "Appointment" WHERE "tenantId" = ${t} GROUP BY "patientId"
      ), d AS MATERIALIZED (
        SELECT "patientId", sum("totalMinor" - "paidMinor")::bigint AS owed FROM "Invoice"
        WHERE "tenantId" = ${t} AND ${seesMoney}::boolean AND status IN ('ISSUED', 'PARTIALLY_PAID') AND (${scoped}::uuid[] IS NULL OR "branchId" = ANY(${scoped}::uuid[]))
        GROUP BY "patientId"
      ), w AS MATERIALIZED (
        SELECT "patientId", max("paperDate") AS last FROM "ImportedPaper" WHERE "tenantId" = ${t} GROUP BY "patientId"
      )
      SELECT p.id, p.mrn, p."lastName", p."firstName", p."middleName", p.phone, p."birthDate", p."birthYearOnly",
             ${last} AS "lastVisit", coalesce(v.missed, 0) AS "noShows", d.owed AS "debtMinor", (count(*) OVER ())::int AS total
      FROM "Patient" p LEFT JOIN v ON v."patientId" = p.id LEFT JOIN d ON d."patientId" = p.id LEFT JOIN w ON w."patientId" = p.id
      WHERE p."tenantId" = ${t} AND p.status = 'ACTIVE' AND ${where}
        AND NOT EXISTS (SELECT 1 FROM "Admission" a WHERE a."patientId" = p.id AND a.outcome = 'DIED')
      ORDER BY ${order}, p.id LIMIT ${TAKE}`,
  );
  return { rows, total: rows[0]?.total ?? 0 };
}

/** Lists whose patients may be invited: a birthday or a debt is not a reason for a "come and see us" message. */
export const INVITE_LISTS: readonly RecallList[] = ["absent", "no_show", "no_visit"];

function assertInvitable(ctx: ClinicContext, list: RecallList) {
  requirePermission(ctx, "appointments.manage");
  if (!INVITE_LISTS.includes(list)) throw new DomainError("errors.invalidInput");
}

/** How many of the shown patients an invitation would reach (asked before anything is sent). */
export async function recallReach(ctx: ClinicContext, list: RecallList, patientIds: string[]) {
  assertInvitable(ctx, list);
  const r = await inClinic(ctx, (tx) => inviteReach(tx, ctx.tenant.id, patientIds));
  return { off: r.off, ready: r.ready.length, recent: r.recent };
}

/** Sends the invitation to everyone on the list who may get one. The list is read again: the browser only names it. */
export async function inviteRecall(ctx: ClinicContext, list: RecallList, meta: RequestMeta): Promise<{ queued: number }> {
  assertInvitable(ctx, list);
  const { rows } = await recallList(ctx, list);
  return inClinic(ctx, async (tx) => {
    const reach = await inviteReach(tx, ctx.tenant.id, rows.map((r) => r.id));
    if (reach.off) throw new DomainError("errors.invitesOff");
    const queued = await queueInvites(tx, ctx.tenant.id, reach.ready, ctx.tenant.timezone);
    if (queued) await auditClinic(tx, ctx, meta, { action: "recall.invited", entityType: "Tenant", entityId: ctx.tenant.id, metadata: { list, queued } });
    return { queued };
  });
}
