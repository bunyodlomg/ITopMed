import "server-only";
import { Prisma } from "@/generated/prisma/client";
import type { ClinicContext } from "../auth/clinic-auth";
import { inClinic, requirePermission } from "../clinic/context";
import type { Tx } from "../db";
import { addDays, todayIn } from "../scheduling/time";

/**
 * The clinic's whole patient base: every patient page by page, and its figures. Dates and counts only,
 * no clinical content. "Came" = a visit in the program or a paper of the doctor's Word archive; several
 * on one day are one.
 */
export const AGE_BANDS = [
  { key: "0", from: 0, to: 17 },
  { key: "18", from: 18, to: 39 },
  { key: "40", from: 40, to: 59 },
  { key: "60", from: 60, to: 74 },
  { key: "75", from: 75, to: 200 },
] as const;
export const BASE_SORTS = ["last", "name", "often", "added"] as const;
export const SEEN_FILTERS = ["month", "halfyear", "away"] as const;
export const PAGE_SIZE = 50;

export interface BaseFilter {
  sort: (typeof BASE_SORTS)[number];
  sex?: "MALE" | "FEMALE";
  age?: (typeof AGE_BANDS)[number]["key"];
  /** Came within 30 days, within half a year, or longer ago than that (or never). */
  seen?: (typeof SEEN_FILTERS)[number];
  page: number;
}

/** The address's values, anything unknown dropped. */
export function baseFilter(sp: Record<string, string | undefined>): BaseFilter {
  const page = Number(sp.page);
  return {
    sort: BASE_SORTS.find((s) => s === sp.sort) ?? "last",
    sex: sp.sex === "MALE" || sp.sex === "FEMALE" ? sp.sex : undefined,
    age: AGE_BANDS.find((b) => b.key === sp.age)?.key,
    seen: SEEN_FILTERS.find((s) => s === sp.seen),
    page: Number.isInteger(page) && page > 0 && page < 100_000 ? page : 1,
  };
}

/**
 * These queries join whole tables. Under row-level security PostgreSQL expects a handful of rows and
 * would compare every patient with every visit (27 s for 15 000 patients); a hash join takes
 * milliseconds. For this transaction only.
 */
const wholeTables = (tx: Tx) => tx.$executeRaw`SET LOCAL enable_nestloop = off`;

const COUNTED = Prisma.sql`status IN ('CHECKED_IN', 'IN_PROGRESS', 'COMPLETED')`;
/** Whole years on `today`, as ageOn() counts them. */
const age = (today: string) => Prisma.sql`extract(year FROM age(${today}::date, p."birthDate"))`;

export async function listPatientBase(ctx: ClinicContext, f: BaseFilter) {
  requirePermission(ctx, "patients.read");
  const t = Prisma.sql`${ctx.tenant.id}::uuid`;
  const today = todayIn(ctx.tenant.timezone);
  const band = AGE_BANDS.find((b) => b.key === f.age);
  const where = [
    Prisma.sql`p."tenantId" = ${t} AND p.status <> 'MERGED'`,
    ...(f.sex ? [Prisma.sql`p.sex = ${f.sex}::"Sex"`] : []),
    ...(band ? [Prisma.sql`${age(today)} BETWEEN ${band.from} AND ${band.to}`] : []),
    ...(f.seen === "month" ? [Prisma.sql`s.last >= ${addDays(today, -30)}::date`] : []),
    ...(f.seen === "halfyear" ? [Prisma.sql`s.last >= ${addDays(today, -182)}::date`] : []),
    ...(f.seen === "away" ? [Prisma.sql`(s.last IS NULL OR s.last < ${addDays(today, -182)}::date)`] : []),
  ];
  const order = {
    last: Prisma.sql`s.last DESC NULLS LAST, p."createdAt" DESC`,
    name: Prisma.sql`p."nameKey"`,
    often: Prisma.sql`coalesce(s.n, 0) DESC, s.last DESC NULLS LAST`,
    added: Prisma.sql`p."createdAt" DESC`,
  }[f.sort];
  return inClinic(ctx, async (tx) => {
    await wholeTables(tx);
    const seen = Prisma.sql`
      SELECT "patientId", max(at) AS last, sum(n) AS n FROM (
        SELECT "patientId", max("startsAt") AS at, count(*) AS n FROM "Appointment" WHERE "tenantId" = ${t} AND ${COUNTED} GROUP BY "patientId"
        UNION ALL
        SELECT "patientId", max("paperDate"), count(*) FROM "ImportedPaper" WHERE "tenantId" = ${t} GROUP BY "patientId"
      ) x GROUP BY "patientId"`;
    const [sum] = await tx.$queryRaw<{ n: number }[]>`WITH s AS MATERIALIZED (${seen}) SELECT count(*)::int AS n FROM "Patient" p LEFT JOIN s ON s."patientId" = p.id WHERE ${Prisma.join(where, " AND ")}`;
    const total = sum?.n ?? 0;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(f.page, pages);
    const ids = (
      await tx.$queryRaw<{ id: string }[]>`
        WITH s AS MATERIALIZED (${seen}) SELECT p.id FROM "Patient" p LEFT JOIN s ON s."patientId" = p.id
        WHERE ${Prisma.join(where, " AND ")} ORDER BY ${order}, p.id LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`
    ).map((r) => r.id);
    const rows = await tx.patient.findMany({ where: { id: { in: ids } }, select: { id: true, mrn: true, lastName: true, firstName: true, middleName: true, birthDate: true, birthYearOnly: true, sex: true, phone: true, status: true, createdAt: true } });
    const at = new Map(ids.map((id, i) => [id, i]));
    return { rows: rows.sort((a, b) => at.get(a.id)! - at.get(b.id)!), total, page, pages };
  });
}

export interface BaseFigures {
  total: number;
  /** Came this calendar month, and of them for the first time ever. */
  month: { came: number; first: number };
  /** Share of patients who came on more than one day, of those who came at all (0-100). */
  returning: number;
  /** The last 12 months, oldest first ("2026-01"). */
  months: { month: string; visits: number; first: number }[];
  ages: { key: string; male: number; female: number; unknown: number }[];
  /** On how many days patients came. */
  often: { key: "1" | "2" | "4" | "7"; patients: number }[];
}

export async function patientBaseFigures(ctx: ClinicContext): Promise<BaseFigures> {
  requirePermission(ctx, "patients.read");
  const t = Prisma.sql`${ctx.tenant.id}::uuid`;
  const tz = ctx.tenant.timezone;
  const today = todayIn(tz);
  const thisMonth = today.slice(0, 7);
  const months = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 12 + i, 1)).toISOString().slice(0, 7));
  return inClinic(ctx, async (tx) => {
    await wholeTables(tx);
    const ages = await tx.$queryRaw<{ band: string; sex: string; n: number }[]>`
      SELECT (CASE WHEN a < 18 THEN '0' WHEN a < 40 THEN '18' WHEN a < 60 THEN '40' WHEN a < 75 THEN '60' ELSE '75' END) AS band, sex, count(*)::int AS n
      FROM (SELECT ${age(today)} AS a, p.sex::text AS sex FROM "Patient" p WHERE p."tenantId" = ${t} AND p.status <> 'MERGED') x GROUP BY 1, 2`;
    const came = await tx.$queryRaw<{ kind: string; key: string; n: number; first: number }[]>`
      WITH d AS MATERIALIZED (
        SELECT "patientId", ("startsAt" AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::date AS day FROM "Appointment" WHERE "tenantId" = ${t} AND ${COUNTED}
        UNION
        SELECT "patientId", ("paperDate" AT TIME ZONE 'UTC' AT TIME ZONE ${tz})::date FROM "ImportedPaper" WHERE "tenantId" = ${t}
      ), f AS MATERIALIZED (SELECT "patientId", min(day) AS first, count(*) AS n FROM d GROUP BY "patientId")
      SELECT 'month' AS kind, to_char(d.day, 'YYYY-MM') AS key, count(*)::int AS n, count(*) FILTER (WHERE d.day = f.first)::int AS first
        FROM d JOIN f USING ("patientId") WHERE d.day >= ${`${months[0]}-01`}::date AND d.day <= ${today}::date GROUP BY 2
      UNION ALL
      SELECT 'often', (CASE WHEN n = 1 THEN '1' WHEN n < 4 THEN '2' WHEN n < 7 THEN '4' ELSE '7' END), count(*)::int, 0 FROM f GROUP BY 2
      UNION ALL
      SELECT 'now', '', count(DISTINCT "patientId")::int, 0 FROM d WHERE day >= ${`${thisMonth}-01`}::date AND day <= ${today}::date`;
    const of = (kind: string, key: string) => came.find((r) => r.kind === kind && r.key === key);
    const often = (["1", "2", "4", "7"] as const).map((key) => ({ key, patients: of("often", key)?.n ?? 0 }));
    const all = often.reduce((s, x) => s + x.patients, 0);
    const count = (band: string, sex: string) => ages.find((r) => r.band === band && r.sex === sex)?.n ?? 0;
    return {
      total: ages.reduce((s, r) => s + r.n, 0),
      month: { came: of("now", "")?.n ?? 0, first: of("month", thisMonth)?.first ?? 0 },
      returning: all ? Math.round(((all - often[0]!.patients) / all) * 100) : 0,
      months: months.map((month) => ({ month, visits: of("month", month)?.n ?? 0, first: of("month", month)?.first ?? 0 })),
      ages: AGE_BANDS.map((b) => ({ key: b.key, male: count(b.key, "MALE"), female: count(b.key, "FEMALE"), unknown: count(b.key, "UNKNOWN") })),
      often,
    };
  });
}
