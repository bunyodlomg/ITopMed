import "server-only";
import { methodGroup, type MethodGroup } from "@/lib/finance-period";
import { templatesForService } from "@/lib/service-template";
import type { ClinicContext } from "../auth/clinic-auth";
import { branchWhere, inClinic } from "../clinic/context";
import { isStudyOf, printedLines, studyTemplates } from "../emr/handover";
import { studyKindOf } from "../emr/visit-tasks";
import { DomainError } from "../errors";
import { addDays, isLocalDate, localToInstant } from "../scheduling/time";

/**
 * One day of the clinic on one page: what the cash desk took and gave back, whom the reception
 * received, and the two compared with what the doctors did. Each part only for the people whose
 * work it is. Amounts, counts, patient names and kinds of difference - no clinical content.
 * Sums are in the clinic's currency.
 */
export type Groups = Record<MethodGroup, bigint>;
export interface CashDay {
  patients: number;
  payments: number;
  received: Groups;
  refunded: Groups;
  receivedMinor: bigint;
  refundedMinor: bigint;
  /** Of what was received: for bills of earlier days (old debts). */
  forOlderMinor: bigint;
  refunds: { id: string; at: Date; patient: string; method: string; amountMinor: bigint; by: string }[];
  byCashier: { name: string; receivedMinor: bigint; refundedMinor: bigint }[];
}
export interface DeskDay {
  patients: number;
  returning: number;
  paying: number;
  owing: number;
  free: number;
  /** Null for people who do not work with bills. */
  billedMinor: bigint;
  paidMinor: bigint;
}
export const DAY_ISSUES = ["notBilled", "doneNotBilled", "paidNotDone", "printedUnpaid", "unpaid", "toReturn"] as const;
export type DayIssue = (typeof DAY_ISSUES)[number];
export interface Reconciliation {
  desk: { patients: number; services: number; minor: bigint };
  doctor: { patients: number; services: number; minor: bigint };
  cash: { patients: number; services: number; minor: bigint };
  /** Billed and not paid; paid more than the bills cost (waits for the patient). */
  debtMinor: bigint;
  creditMinor: bigint;
  /** Billed and not done yet. */
  notDoneMinor: bigint;
  cancelled: { services: number; minor: bigint };
  /** Counted minus expected cash of the shifts closed that day. */
  shiftDifferenceMinor: bigint;
  issues: { patientId: string; patient: string; mrn: string; kinds: { kind: DayIssue; count: number; minor: bigint }[] }[];
}
export interface DayReport {
  day: string;
  currency: string;
  cash: CashDay | null;
  desk: DeskDay | null;
  compare: Reconciliation | null;
}

const groups = (): Groups => ({ cash: 0n, card: 0n, other: 0n });
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const nameOf = (p: { lastName: string; firstName: string; middleName: string | null }) => [p.lastName, p.firstName, p.middleName].filter(Boolean).join(" ");

/** Which parts of the day's report this person sees. */
export function dayReportParts(ctx: ClinicContext) {
  const can = (p: Parameters<typeof ctx.permissions.has>[0]) => ctx.permissions.has(p);
  const finance = can("finance.reports");
  return {
    cash: finance || (can("cash.shift") && can("billing.read")),
    desk: finance || can("queue.manage") || can("reports.operational"),
    compare: finance,
  };
}

export async function dayReport(ctx: ClinicContext, day: string): Promise<DayReport> {
  const parts = dayReportParts(ctx);
  if (!parts.cash && !parts.desk) throw new DomainError("errors.forbidden");
  if (!isLocalDate(day)) throw new DomainError("errors.invalidInput");
  const tz = ctx.tenant.timezone;
  const currency = ctx.tenant.currency;
  const from = localToInstant(day, 0, tz);
  const at = { gte: from, lt: localToInstant(addDays(day, 1), 0, tz) };
  const branch = branchWhere(ctx);
  const tenantId = ctx.tenant.id;
  const person = { select: { id: true, mrn: true, sex: true, lastName: true, firstName: true, middleName: true } } as const;

  return inClinic(ctx, async (tx) => {
    const bills = await tx.invoice.findMany({
      where: { tenantId, currency, status: { in: ["ISSUED", "PARTIALLY_PAID", "PAID"] }, issuedAt: at, ...branch },
      select: {
        totalMinor: true,
        paidMinor: true,
        debtApprovedAt: true,
        patientId: true,
        patient: person,
        lines: { select: { id: true, totalMinor: true, discountKind: true, service: { select: { id: true, name: true, kind: true } } } },
      },
    });

    let cash: CashDay | null = null;
    if (parts.cash) {
      const payments = await tx.payment.findMany({
        where: { tenantId, currency, movedFromId: null, receivedAt: at, ...branch },
        select: { amountMinor: true, method: true, receivedById: true, invoice: { select: { patientId: true, issuedAt: true } } },
      });
      const refunds = await tx.refund.findMany({
        where: { tenantId, reason: { not: "MOVED_TO_BILL" }, createdAt: at, payment: { currency, ...branch } },
        select: { id: true, amountMinor: true, createdAt: true, createdById: true, payment: { select: { method: true, invoice: { select: { patient: person } } } } },
        orderBy: { createdAt: "asc" },
      });
      const staffIds = [...new Set([...payments.map((p) => p.receivedById), ...refunds.map((r) => r.createdById)])];
      const staff = new Map((staffIds.length ? await tx.user.findMany({ where: { id: { in: staffIds } }, select: { id: true, fullName: true } }) : []).map((u) => [u.id, u.fullName]));
      const received = groups();
      const refunded = groups();
      const by = new Map<string, CashDay["byCashier"][number]>();
      const row = (id: string) => {
        const r = by.get(id) ?? { name: staff.get(id) ?? "—", receivedMinor: 0n, refundedMinor: 0n };
        by.set(id, r);
        return r;
      };
      for (const p of payments) {
        received[methodGroup(p.method)] += p.amountMinor;
        row(p.receivedById).receivedMinor += p.amountMinor;
      }
      for (const r of refunds) {
        refunded[methodGroup(r.payment.method)] += r.amountMinor;
        row(r.createdById).refundedMinor += r.amountMinor;
      }
      cash = {
        patients: new Set(payments.map((p) => p.invoice.patientId)).size,
        payments: payments.length,
        received,
        refunded,
        receivedMinor: received.cash + received.card + received.other,
        refundedMinor: refunded.cash + refunded.card + refunded.other,
        forOlderMinor: payments.filter((p) => p.invoice.issuedAt && p.invoice.issuedAt < from).reduce((s, p) => s + p.amountMinor, 0n),
        refunds: refunds.map((r) => ({ id: r.id, at: r.createdAt, patient: nameOf(r.payment.invoice.patient), method: r.payment.method, amountMinor: r.amountMinor, by: staff.get(r.createdById) ?? "—" })),
        byCashier: [...by.values()],
      };
    }

    // Received: came to the desk that day (checked in), not only booked.
    const visits = await tx.appointment.findMany({
      where: { tenantId, startsAt: at, status: { in: ["CHECKED_IN", "IN_PROGRESS", "COMPLETED"] }, ...branch },
      select: { id: true, patientId: true, source: true, patient: person },
    });
    const seen = new Set(visits.map((v) => v.patientId));
    const billsBy = new Map<string, typeof bills>();
    for (const b of bills) billsBy.set(b.patientId, [...(billsBy.get(b.patientId) ?? []), b]);
    const billsOf = (id: string) => billsBy.get(id) ?? [];
    const freeReturn = (id: string) => billsOf(id).some((b) => b.lines.some((l) => (l.discountKind === "FOLLOW_UP" || l.discountKind === "FOLLOW_UP_EXCEPTION") && l.service?.kind === "CONSULTATION"));
    const returning = new Set([...visits.filter((v) => v.source === "FOLLOW_UP").map((v) => v.patientId), ...[...seen].filter(freeReturn)]);
    const billedMinor = bills.reduce((s, b) => s + b.totalMinor, 0n);
    const paidMinor = bills.reduce((s, b) => s + min(b.paidMinor, b.totalMinor), 0n);
    const desk: DeskDay | null = parts.desk
      ? {
          patients: seen.size,
          returning: returning.size,
          paying: new Set(bills.filter((b) => min(b.paidMinor, b.totalMinor) > 0n).map((b) => b.patientId)).size,
          owing: new Set(bills.filter((b) => b.paidMinor < b.totalMinor).map((b) => b.patientId)).size,
          free: [...seen].filter((id) => billsOf(id).every((b) => b.totalMinor === 0n)).length,
          billedMinor,
          paidMinor,
        }
      : null;
    if (!parts.compare) return { day, currency, cash, desk, compare: null };

    const encounters = await tx.encounter.findMany({ where: { tenantId, startedAt: at, ...branch }, select: { patientId: true, status: true, patient: person } });
    const people = new Map([...visits, ...bills, ...encounters].map((x) => [x.patientId, x.patient]));
    const ids = [...people.keys()];
    const studies = await tx.diagnosticResult.findMany({ where: { tenantId, patientId: { in: ids }, enteredInErrorAt: null, performedAt: at }, select: { patientId: true, title: true, kind: true } });
    const tests = await tx.labOrderItem.findMany({
      where: { order: { tenantId, patientId: { in: ids }, orderedAt: at, status: { in: ["COLLECTED", "RESULTED", "VERIFIED"] } } },
      select: { serviceId: true, order: { select: { patientId: true } } },
    });
    const templates = await studyTemplates(tx, tenantId);
    const withPapers = new Set((await tx.paperHandover.findMany({ where: { tenantId, patientId: { in: ids } }, select: { patientId: true }, distinct: ["patientId"] })).map((p) => p.patientId));

    const done = { patients: new Set<string>(), services: 0, minor: 0n };
    const settled = { patients: new Set<string>(), services: 0 };
    let notDoneMinor = 0n;
    const issues: Reconciliation["issues"] = [];
    for (const id of ids) {
      const p = people.get(id)!;
      const mine = billsOf(id);
      const own = encounters.filter((e) => e.patientId === id);
      const results = studies.filter((r) => r.patientId === id);
      const lines = mine.flatMap((b) => b.lines.map((l) => ({ ...l, paid: b.paidMinor >= b.totalMinor, debtAllowed: b.debtApprovedAt !== null })));
      const kinds = new Map<DayIssue, { count: number; minor: bigint }>();
      const add = (kind: DayIssue, minor = 0n) => {
        const k = kinds.get(kind) ?? { count: 0, minor: 0n };
        kinds.set(kind, { count: k.count + 1, minor: k.minor + minor });
      };
      const isDone = (s: { id: string; name: string; kind: string }) => {
        if (s.kind === "CONSULTATION") return own.some((e) => e.status === "CLOSED");
        if (s.kind === "LAB_TEST") return tests.some((x) => x.order.patientId === id && x.serviceId === s.id);
        if (results.some((r) => isStudyOf(s, r, templates, p.sex))) return true;
        // A service without a form of its own leaves no result: the visit itself stands for it.
        return studyKindOf(s.name) === null && !templatesForService(s, templates, p.sex).length && own.length > 0;
      };
      for (const l of lines) {
        if (l.paid) {
          settled.services++;
          settled.patients.add(id);
        }
        if (!l.service) continue;
        if (isDone(l.service)) {
          done.services++;
          done.minor += l.totalMinor;
          done.patients.add(id);
        } else {
          notDoneMinor += l.totalMinor;
          if (l.paid && l.totalMinor > 0n) add("paidNotDone", l.totalMinor);
        }
      }
      // Done, with nothing on the bill for it.
      for (const r of results) if (!lines.some((l) => l.service && isStudyOf(l.service, r, templates, p.sex))) add("doneNotBilled");
      if (own.length && !lines.length && !returning.has(id)) add("notBilled");
      if (withPapers.has(id) && lines.some((l) => !l.paid && !l.debtAllowed)) {
        const printed = await printedLines(tx, ctx, id);
        for (const l of lines) if (!l.paid && !l.debtAllowed && printed.has(l.id)) add("printedUnpaid", l.totalMinor);
      }
      for (const b of mine) {
        if (min(b.paidMinor, b.totalMinor) > 0n) settled.patients.add(id);
        if (b.totalMinor > b.paidMinor) add("unpaid", b.totalMinor - b.paidMinor);
        if (b.paidMinor > b.totalMinor) add("toReturn", b.paidMinor - b.totalMinor);
      }
      if (kinds.size) issues.push({ patientId: id, patient: nameOf(p), mrn: p.mrn, kinds: DAY_ISSUES.filter((k) => kinds.has(k)).map((kind) => ({ kind, ...kinds.get(kind)! })) });
    }
    const off = await tx.invoiceLineCancellation.aggregate({ where: { tenantId, cancelledAt: at, invoice: { currency, ...branch } }, _count: { _all: true }, _sum: { totalMinor: true } });
    const shifts = await tx.cashShift.aggregate({ where: { tenantId, currency, status: "CLOSED", closedAt: at, ...branch }, _sum: { differenceMinor: true } });
    return {
      day,
      currency,
      cash,
      desk,
      compare: {
        desk: { patients: new Set(bills.filter((b) => b.lines.length).map((b) => b.patientId)).size, services: bills.reduce((s, b) => s + b.lines.length, 0), minor: billedMinor },
        doctor: { patients: done.patients.size, services: done.services, minor: done.minor },
        cash: { patients: settled.patients.size, services: settled.services, minor: paidMinor },
        debtMinor: billedMinor - paidMinor,
        creditMinor: bills.reduce((s, b) => s + (b.paidMinor > b.totalMinor ? b.paidMinor - b.totalMinor : 0n), 0n),
        notDoneMinor,
        cancelled: { services: off._count._all, minor: off._sum.totalMinor ?? 0n },
        shiftDifferenceMinor: shifts._sum.differenceMinor ?? 0n,
        issues: issues.sort((a, b) => a.patient.localeCompare(b.patient)),
      },
    };
  });
}
