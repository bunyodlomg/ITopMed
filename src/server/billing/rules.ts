import "server-only";
import type { DiscountKind, Prisma } from "@/generated/prisma/client";
import { percentOf, type PriceRules } from "@/lib/price-rules";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic, requirePermission } from "../clinic/context";
import type { Tx } from "../db";
import { DomainError } from "../errors";
import { addDays, instantToLocalDate, localToInstant, todayIn } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";

/**
 * Clinic pricing rules applied automatically to a draft invoice before it is
 * issued (the desk and extra services use them):
 *  - BENEFIT   the patient's privileged category (percent set by the clinic);
 *  - PACKAGE   all services of a package billed together (package percent);
 *  - FOLLOW_UP a repeat consultation (same service) within N days of the
 *              first, paid consultation is free (N = clinic setting, default 10),
 *              however often the patient comes back; after that one more paid
 *              consultation opens the next N days. Counted in the clinic's own
 *              calendar days: paid on the 1st, free through the whole of the 11th.
 *              A consultation that cost nothing (discounted to zero) opens none, except
 *              one waived by a relief: whoever could not pay is not asked again at once.
 *              The owner may give any other service (ECG, echo…) a period of its own, or
 *              a consultation another one (Service.followUpDays);
 *  - FOLLOW_UP_EXCEPTION  free outside that period - only with the
 *              billing.free_visit permission, a written reason, and who allowed it.
 * Per line the single best rule wins (rules never add up). Staff discounts
 * typed by hand stay as they are (MANUAL). A relief (RELIEF) is given on an issued
 * bill by relief.ts, never here. Every rule applied is audited
 * (amounts and kinds only, never clinical content).
 */

export interface FreeVisitException {
  reason: string;
}

interface Rule {
  kind: DiscountKind;
  discountMinor: bigint;
  reason: string;
  approvedById?: string;
}

async function freeFollowUpDays(tx: Tx, tenantId: string): Promise<number> {
  const p = await tx.clinicPolicy.findUnique({ where: { tenantId }, select: { freeFollowUpDays: true } });
  return p?.freeFollowUpDays ?? 10;
}

/** How long the same service is free after a paid one (0 = always paid). */
export function returnDays(s: { kind: string; followUpDays: number | null }, clinicDays: number): number {
  return s.followUpDays ?? (s.kind === "CONSULTATION" ? clinicDays : 0);
}

/** A consultation billed at or after this moment still makes today's repeat free. */
function freePeriodStart(days: number, tz: string): Date {
  return localToInstant(addDays(todayIn(tz), -days), 0, tz);
}

/** A service that opens a free period: it stands on a real bill and was not itself free. */
function opensFreePeriod(tenantId: string, patientIds: string[]) {
  return {
    tenantId,
    OR: [{ discountKind: "RELIEF" }, { totalMinor: { gt: 0n }, discountKind: null }, { totalMinor: { gt: 0n }, discountKind: { in: ["MANUAL", "BENEFIT", "PACKAGE"] } }],
    invoice: { tenantId, patientId: { in: patientIds }, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] } },
  } satisfies Prisma.InvoiceLineWhereInput;
}

/**
 * Was this service already paid for within `days`? The anchor is the last
 * time the same service was given and was not itself free.
 */
async function withinFreePeriod(tx: Tx, tenantId: string, patientId: string, serviceId: string, days: number, invoiceId: string, tz: string): Promise<boolean> {
  if (days <= 0) return false;
  const since = freePeriodStart(days, tz);
  const anchor = await tx.invoiceLine.findFirst({
    where: { ...opensFreePeriod(tenantId, [patientId]), serviceId, invoiceId: { not: invoiceId }, createdAt: { gte: since } },
    select: { id: true },
  });
  return Boolean(anchor);
}

export async function applyPriceRules(ctx: ClinicContext, invoiceId: string, opts: { freeVisit?: FreeVisitException } = {}, meta: RequestMeta): Promise<{ applied: { kind: DiscountKind; lines: number }[] }> {
  // Clinic rules (benefit category, package, free follow-up) apply to charged services too.
  requirePermission(ctx, "billing.invoice", "billing.charge");
  if (opts.freeVisit) {
    requirePermission(ctx, "billing.free_visit");
    if (opts.freeVisit.reason.trim().length < 3) throw new DomainError("errors.freeVisitReasonRequired");
  }
  return inClinic(ctx, async (tx) => {
    const inv = await tx.invoice.findUnique({
      where: { id: invoiceId },
      select: { id: true, status: true, patientId: true, lines: { select: { id: true, serviceId: true, quantity: true, unitPriceMinor: true, discountMinor: true, discountKind: true, service: { select: { kind: true, followUpDays: true } } } } },
    });
    if (!inv) throw new DomainError("errors.notFound");
    if (inv.status !== "DRAFT") throw new DomainError("errors.invoiceNotDraft");

    const patient = await tx.patient.findUnique({ where: { id: inv.patientId }, select: { benefitCategoryId: true } });
    const benefit = patient?.benefitCategoryId ? await tx.benefitCategory.findFirst({ where: { id: patient.benefitCategoryId, archivedAt: null }, select: { name: true, discountPercent: true } }) : null;
    const chosen = new Set(inv.lines.map((l) => l.serviceId).filter((x): x is string => Boolean(x)));
    const packages = await tx.servicePackage.findMany({ where: { archivedAt: null, discountPercent: { gt: 0 } }, select: { name: true, discountPercent: true, items: { select: { serviceId: true } } } });
    const complete = packages.filter((p) => p.items.length > 0 && p.items.every((i) => chosen.has(i.serviceId)));
    const clinicDays = await freeFollowUpDays(tx, ctx.tenant.id);

    const applied = new Map<DiscountKind, number>();
    let changed = false;
    for (const line of inv.lines) {
      // A discount the staff typed by hand is never overwritten.
      if (line.discountKind === "MANUAL" || (line.discountMinor > 0n && line.discountKind === null) || line.discountKind === "FOLLOW_UP_EXCEPTION") continue;
      const gross = line.unitPriceMinor * BigInt(line.quantity);
      const candidates: Rule[] = [];
      if (benefit) candidates.push({ kind: "BENEFIT", discountMinor: percentOf(gross, benefit.discountPercent), reason: `Imtiyoz: ${benefit.name}` });
      for (const p of complete) {
        if (line.serviceId && p.items.some((i) => i.serviceId === line.serviceId)) candidates.push({ kind: "PACKAGE", discountMinor: percentOf(gross, p.discountPercent), reason: `Paket: ${p.name}` });
      }
      if (line.serviceId && line.service) {
        const visit = line.service.kind === "CONSULTATION";
        const days = returnDays(line.service, clinicDays);
        if (await withinFreePeriod(tx, ctx.tenant.id, inv.patientId, line.serviceId, days, inv.id, ctx.tenant.timezone)) {
          candidates.push({ kind: "FOLLOW_UP", discountMinor: gross, reason: `${visit ? "Qayta ko'rik" : "Qayta tekshiruv"} (${days} kun ichida)` });
        } else if (visit && opts.freeVisit) {
          candidates.push({ kind: "FOLLOW_UP_EXCEPTION", discountMinor: gross, reason: `Bepul qayta ko'rik (istisno): ${opts.freeVisit.reason.trim().slice(0, 200)}`, approvedById: ctx.principal.user.id });
        }
      }
      const best = candidates.filter((c) => c.discountMinor > 0n).sort((a, b) => (b.discountMinor > a.discountMinor ? 1 : b.discountMinor < a.discountMinor ? -1 : 0))[0];
      const discount = !best ? 0n : best.discountMinor > gross ? gross : best.discountMinor;
      // Already so (the cashier adds lines one by one and the rules run after each). A rule that
      // holds no longer (a package's other service was taken off) gives the full price back.
      if (line.discountMinor === discount && line.discountKind === (best?.kind ?? null)) continue;
      // Invoice lines are never updated (insert/delete only, on drafts): replace the line.
      const old = await tx.invoiceLine.findUniqueOrThrow({ where: { id: line.id } });
      await tx.invoiceLine.delete({ where: { id: line.id } });
      await tx.invoiceLine.create({
        data: {
          id: uuidv7(),
          tenantId: old.tenantId,
          invoiceId: old.invoiceId,
          serviceId: old.serviceId,
          description: old.description,
          quantity: old.quantity,
          unitPriceMinor: old.unitPriceMinor,
          createdById: old.createdById,
          discountMinor: discount,
          totalMinor: gross - discount,
          discountKind: best?.kind ?? null,
          discountReason: best?.reason.slice(0, 300) ?? null,
          discountApprovedById: best?.approvedById ?? null,
        },
      });
      changed = true;
      if (best) applied.set(best.kind, (applied.get(best.kind) ?? 0) + 1);
    }
    if (changed) {
      const lines = await tx.invoiceLine.findMany({ where: { invoiceId }, select: { unitPriceMinor: true, quantity: true, discountMinor: true } });
      const subtotal = lines.reduce((s, l) => s + l.unitPriceMinor * BigInt(l.quantity), 0n);
      const discount = lines.reduce((s, l) => s + l.discountMinor, 0n);
      await tx.invoice.update({ where: { id: invoiceId }, data: { subtotalMinor: subtotal, discountMinor: discount, totalMinor: subtotal - discount } });
      for (const [kind, n] of applied) {
        await auditClinic(tx, ctx, meta, {
          action: kind === "FOLLOW_UP_EXCEPTION" ? "billing.free_visit_exception" : "billing.price_rule_applied",
          entityType: "Invoice",
          entityId: invoiceId,
          metadata: { kind, lines: n },
        });
      }
    }
    return { applied: [...applied].map(([kind, lines]) => ({ kind, lines })) };
  });
}

/** The clinic's percentage rules for the screens where services are chosen (see src/lib/price-rules.ts). */
export async function priceRulesFor(ctx: ClinicContext, patientId: string | null): Promise<PriceRules> {
  requirePermission(ctx, "billing.read", "billing.invoice", "billing.charge");
  return inClinic(ctx, async (tx) => {
    const benefits = await tx.benefitCategory.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null }, select: { id: true, discountPercent: true } });
    const packages = await tx.servicePackage.findMany({ where: { tenantId: ctx.tenant.id, archivedAt: null, discountPercent: { gt: 0 } }, select: { discountPercent: true, items: { select: { serviceId: true } } } });
    const patient = patientId ? await tx.patient.findUnique({ where: { id: patientId }, select: { benefitCategoryId: true } }) : null;
    return {
      benefitPercent: benefits.find((b) => b.id === patient?.benefitCategoryId)?.discountPercent ?? 0,
      benefits: Object.fromEntries(benefits.map((b) => [b.id, b.discountPercent])),
      packages: packages.map((p) => ({ percent: p.discountPercent, serviceIds: p.items.map((i) => i.serviceId) })),
    };
  });
}

/** One paid service and the free period it opened. Days are the clinic's calendar days. */
export interface FreeVisit {
  serviceId: string;
  name: string;
  /** A doctor's visit; false = a test the owner gave a free period of its own. */
  consultation: boolean;
  /** The day it was billed. */
  paidOn: string;
  /** The last day a return costs nothing (that whole day included). */
  lastDay: string;
  /** Days left after today: 0 = today is the last one. */
  daysLeft: number;
}

/** Dates only, no sums: whoever receives or books patients may see them, with or without access to bills. */
export function seesFreeVisits(ctx: ClinicContext): boolean {
  return (["billing.read", "billing.invoice", "billing.charge", "queue.manage", "appointments.manage"] as const).some((p) => ctx.permissions.has(p));
}

type Billed = { createdAt: Date; service: { id: string; name: string; kind: string; followUpDays: number | null } };

function freeVisit(l: Billed, clinicDays: number, tz: string): FreeVisit {
  const paidOn = instantToLocalDate(l.createdAt, tz);
  const lastDay = addDays(paidOn, returnDays(l.service, clinicDays));
  return { serviceId: l.service.id, name: l.service.name, consultation: l.service.kind === "CONSULTATION", paidOn, lastDay, daysLeft: Math.round((Date.parse(lastDay) - Date.parse(todayIn(tz))) / 86_400_000) };
}

const freeVisitSelect = { createdAt: true, service: { select: { id: true, name: true, kind: true, followUpDays: true } }, invoice: { select: { patientId: true } } } as const;

/** The longest period any service has: how far back a bill may still make something free. */
async function longestPeriod(tx: Tx, tenantId: string, clinicDays: number): Promise<number> {
  const own = await tx.service.aggregate({ where: { tenantId, followUpDays: { gt: clinicDays } }, _max: { followUpDays: true } });
  return own._max.followUpDays ?? clinicDays;
}

/** patient id -> what is free for them today, the longest lasting first. */
async function freeServices(tx: Tx, ctx: ClinicContext, ids: string[], only: "visits" | "all"): Promise<Map<string, FreeVisit[]>> {
  const out = new Map<string, FreeVisit[]>();
  const clinicDays = await freeFollowUpDays(tx, ctx.tenant.id);
  const longest = await longestPeriod(tx, ctx.tenant.id, clinicDays);
  if (longest <= 0) return out;
  const tz = ctx.tenant.timezone;
  const paid = await tx.invoiceLine.findMany({
    where: {
      ...opensFreePeriod(ctx.tenant.id, ids),
      createdAt: { gte: freePeriodStart(longest, tz) },
      service: only === "visits" ? { kind: "CONSULTATION" } : { OR: [{ kind: "CONSULTATION" }, { followUpDays: { gt: 0 } }] },
    },
    orderBy: { createdAt: "desc" },
    select: freeVisitSelect,
  });
  // Newest first: the first line of a service is the one that counts.
  for (const l of paid) {
    if (!l.service || returnDays(l.service, clinicDays) <= 0) continue;
    const list = out.get(l.invoice.patientId) ?? [];
    const f = freeVisit({ createdAt: l.createdAt, service: l.service }, clinicDays, tz);
    if (f.daysLeft >= 0 && !list.some((x) => x.serviceId === f.serviceId)) list.push(f);
    if (list.length) out.set(l.invoice.patientId, list);
  }
  for (const list of out.values()) list.sort((a, b) => Number(b.consultation) - Number(a.consultation) || b.daysLeft - a.daysLeft);
  return out;
}

/**
 * Who among these patients may come back free today, for lists and queues: patient id -> their free
 * consultations, the longest lasting first. Empty for people who neither bill nor receive patients.
 */
export async function freeVisitsOf(ctx: ClinicContext, patientIds: string[]): Promise<Map<string, FreeVisit[]>> {
  const out = new Map<string, FreeVisit[]>();
  const ids = [...new Set(patientIds)];
  if (!ids.length || !seesFreeVisits(ctx)) return out;
  return inClinic(ctx, (tx) => freeServices(tx, ctx, ids, "visits"));
}

/** Patients who may come back free today, the latest payment first (the patient list's filter). */
export async function freeVisitPatientIds(tx: Tx, ctx: ClinicContext, take: number): Promise<string[]> {
  const days = await freeFollowUpDays(tx, ctx.tenant.id);
  const longest = await longestPeriod(tx, ctx.tenant.id, days);
  if (longest <= 0) return [];
  const tz = ctx.tenant.timezone;
  const rows = await tx.$queryRaw<{ patientId: string }[]>`
    SELECT i."patientId" FROM "InvoiceLine" l
      JOIN "Invoice" i ON i.id = l."invoiceId" AND i."tenantId" = ${ctx.tenant.id}::uuid
      JOIN "Service" s ON s.id = l."serviceId" AND s."tenantId" = ${ctx.tenant.id}::uuid
     WHERE l."tenantId" = ${ctx.tenant.id}::uuid AND l."createdAt" >= ${freePeriodStart(longest, tz)}
       AND s.kind = 'CONSULTATION' AND COALESCE(s."followUpDays", ${days}::int) > 0
       AND l."createdAt" >= ((${todayIn(tz)}::date - COALESCE(s."followUpDays", ${days}::int))::timestamp AT TIME ZONE ${tz}) AT TIME ZONE 'UTC'
       AND (l."discountKind" = 'RELIEF' OR (l."totalMinor" > 0 AND (l."discountKind" IS NULL OR l."discountKind" IN ('MANUAL', 'BENEFIT', 'PACKAGE'))))
       AND i.status IN ('ISSUED', 'PARTIALLY_PAID', 'PAID')
     GROUP BY i."patientId" ORDER BY max(l."createdAt") DESC, i."patientId" LIMIT ${take}`;
  return rows.map((r) => r.patientId);
}

export interface FollowUpStatus {
  /** The clinic's free period (0 = the rule is off). */
  days: number;
  /** What is free for this patient today: consultations first, then tests with a period of their own. */
  free: FreeVisit[];
  /** No consultation is free: the last paid one, whose free period is over (null = never paid for one). */
  ended: FreeVisit | null;
}

/**
 * Where one patient stands today: free until when, or to pay and since when. The screens show it
 * before anyone asks for money, so nobody is asked for a sum the bill will not have.
 */
export async function followUpStatus(ctx: ClinicContext, patientId: string): Promise<FollowUpStatus> {
  if (!seesFreeVisits(ctx)) throw new DomainError("errors.forbidden");
  return inClinic(ctx, async (tx) => {
    const free = (await freeServices(tx, ctx, [patientId], "all")).get(patientId) ?? [];
    const days = await freeFollowUpDays(tx, ctx.tenant.id);
    if (days <= 0 || free.some((f) => f.consultation)) return { days, free, ended: null };
    const last = await tx.invoiceLine.findFirst({ where: { ...opensFreePeriod(ctx.tenant.id, [patientId]), service: { kind: "CONSULTATION", OR: [{ followUpDays: null }, { followUpDays: { gt: 0 } }] } }, orderBy: { createdAt: "desc" }, select: freeVisitSelect });
    return { days, free, ended: last?.service ? freeVisit({ createdAt: last.createdAt, service: last.service }, days, ctx.tenant.timezone) : null };
  });
}
