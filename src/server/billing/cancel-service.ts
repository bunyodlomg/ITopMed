import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { assertBranch, auditClinic, branchWhere, inClinic, requirePermission } from "../clinic/context";
import type { Tx } from "../db";
import { visitTasksFor } from "../emr/visit-tasks";
import { DomainError } from "../errors";
import { addDays, localToInstant, todayIn } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";

/**
 * One service taken off - the small × beside it in the doctor's queue, on the visit, at the desk
 * and at the cashier. The same rule everywhere, in one transaction:
 *  - the service leaves the bill and the rest of the bill stays exactly as it was (prices,
 *    discounts, payments): the patient owes nothing for it; a bill left empty is voided;
 *  - it leaves today's work: the visit's own service, the plan it came from, an uncollected lab order;
 *  - money already paid for it goes back to the patient, so only who may refund can do that.
 * What was taken off, by whom and when is kept (InvoiceLineCancellation) and audited.
 *
 * Staff who only put services on a bill (doctors) take off today's services of their own patients.
 * A service whose result is already saved is the cashier's to take off.
 */

const uuid = z.uuid();
const targetSchema = z.union([
  /** One line of a bill (desk, cashier). */
  z.object({ lineId: uuid }),
  /** A service of the patient's visit today, whatever bill it is on (the doctor). */
  z.object({ patientId: uuid, serviceId: uuid }),
]);
export type CancelTarget = z.input<typeof targetSchema>;

export interface CancelResult {
  /** Money to hand back to the patient now. */
  refundedMinor: bigint;
}

export function mayCancelServices(ctx: ClinicContext): boolean {
  return ctx.permissions.has("billing.invoice") || (ctx.permissions.has("billing.charge") && (ctx.permissions.has("emr.write") || ctx.permissions.has("queue.manage")));
}

/** What goes back to the patient if a line of this bill is taken off. */
export function refundFor(inv: { totalMinor: bigint; paidMinor: bigint }, lineTotalMinor: bigint): bigint {
  const over = inv.paidMinor - (inv.totalMinor - lineTotalMinor);
  return over > 0n ? over : 0n;
}

export async function cancelService(ctx: ClinicContext, raw: CancelTarget, meta: RequestMeta): Promise<CancelResult> {
  requirePermission(ctx, "billing.invoice", "billing.charge");
  if (!mayCancelServices(ctx)) throw new DomainError("errors.forbidden");
  const parsed = targetSchema.safeParse(raw);
  if (!parsed.success) throw new DomainError("errors.notFound");
  const target = parsed.data;
  const chargeOnly = !ctx.permissions.has("billing.invoice");
  const tz = ctx.tenant.timezone;
  const day = todayIn(tz);
  const from = localToInstant(day, 0, tz);
  const to = localToInstant(addDays(day, 1), 0, tz);

  // 1. What is asked and whether this person may do it: nothing is written yet.
  const found = await inClinic(ctx, async (tx) => {
    const lines = await tx.invoiceLine.findMany({
      where:
        "lineId" in target
          ? { id: target.lineId, invoice: { status: { not: "VOID" } } }
          : { serviceId: target.serviceId, invoice: { patientId: target.patientId, status: { not: "VOID" }, createdAt: { gte: from, lt: to }, ...branchWhere(ctx) } },
      select: { id: true, serviceId: true, invoiceId: true, invoice: { select: { patientId: true, branchId: true, createdAt: true } } },
      orderBy: { id: "asc" },
    });
    if ("lineId" in target && !lines.length) throw new DomainError("errors.notFound");
    const patientId = "lineId" in target ? lines[0]!.invoice.patientId : target.patientId;
    const serviceId = "lineId" in target ? lines[0]!.serviceId : target.serviceId;
    for (const l of lines) assertBranch(ctx, l.invoice.branchId);
    const visits = await tx.appointment.findMany({
      where: { patientId, startsAt: { gte: from, lt: to }, status: { notIn: ["CANCELLED", "NO_SHOW"] }, ...branchWhere(ctx) },
      select: { id: true, serviceId: true, status: true, doctorProfileId: true, patient: { select: { sex: true } } },
    });
    if (!lines.length && !visits.some((v) => v.serviceId === serviceId)) throw new DomainError("errors.notFound");
    const today = lines.every((l) => l.invoice.createdAt >= from && l.invoice.createdAt < to);
    if (chargeOnly) {
      if (!today) throw new DomainError("errors.forbidden");
      if (!ctx.permissions.has("queue.manage")) {
        const me = await tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { id: true } });
        const own = me && (visits.some((v) => v.doctorProfileId === me.id) || (await tx.encounter.count({ where: { patientId, doctorProfileId: me.id, status: "OPEN" } })) > 0);
        if (!own) throw new DomainError("errors.notYourPatient");
      }
    }
    const collected =
      serviceId && today
        ? await tx.labOrder.count({ where: { patientId, orderedAt: { gte: from, lt: to }, status: { in: ["COLLECTED", "RESULTED", "VERIFIED"] }, items: { some: { serviceId } } } })
        : 0;
    return { patientId, serviceId, today, lineIds: lines.map((l) => l.id), invoiceIds: [...new Set(lines.map((l) => l.invoiceId))].sort(), visits, collected: collected > 0 };
  });
  const { patientId, serviceId } = found;

  if (serviceId && found.today && !ctx.permissions.has("billing.payment")) {
    const tasks = await visitTasksFor(ctx, found.visits.map((v) => ({ appointmentId: v.id, patientId, sex: v.patient.sex, serviceId: v.serviceId, status: v.status })));
    if (found.collected || [...tasks.values()].flat().some((x) => x.serviceId === serviceId && x.done)) throw new DomainError("errors.serviceAlreadyDone");
  }

  // 2. The bill, the money and today's work together, or nothing at all.
  return inClinic(ctx, async (tx) => {
    let refundedMinor = 0n;
    let removed = 0;
    for (const id of found.invoiceIds) {
      const r = await takeOffBill(tx, ctx, id, found.lineIds, meta);
      refundedMinor += r.refundedMinor;
      removed += r.removed;
    }
    // Someone else took it off a moment ago.
    if (found.lineIds.length && !removed) throw new DomainError("errors.notFound");
    if (serviceId && found.today) await takeOffWork(tx, ctx, { patientId, serviceId, from, to }, meta);
    return { refundedMinor };
  });
}

async function takeOffBill(tx: Tx, ctx: ClinicContext, invoiceId: string, lineIds: string[], meta: RequestMeta): Promise<{ removed: number; refundedMinor: bigint }> {
  // Lock the bill: the cashier may be taking the money at this moment.
  await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${invoiceId}::uuid FOR UPDATE`;
  const inv = await tx.invoice.findUniqueOrThrow({ where: { id: invoiceId }, include: { lines: { orderBy: { id: "asc" } } } });
  const off = inv.lines.filter((l) => lineIds.includes(l.id));
  if (inv.status === "VOID" || !off.length) return { removed: 0, refundedMinor: 0n };
  const rest = inv.lines.filter((l) => !lineIds.includes(l.id));
  const subtotal = rest.reduce((s, l) => s + l.unitPriceMinor * BigInt(l.quantity), 0n);
  const discount = rest.reduce((s, l) => s + l.discountMinor, 0n);
  const total = subtotal - discount;

  // Paid more than what is left on the bill: the difference goes back to the patient now.
  const refundedMinor = refundFor(inv, inv.totalMinor - total);
  if (refundedMinor > 0n) await giveBack(tx, ctx, inv, refundedMinor, meta);
  const paid = inv.paidMinor - refundedMinor;

  if (!rest.length) {
    // Nothing left: the bill is void (it keeps its line), and the visit may get a new one.
    await tx.invoice.update({ where: { id: inv.id }, data: { status: "VOID", voidedAt: new Date(), voidReason: "SERVICE_CANCELLED", paidMinor: paid, appointmentId: null }, select: { id: true } });
    await auditClinic(tx, ctx, meta, { action: "invoice.voided", entityType: "Invoice", entityId: inv.id, metadata: { reason: "SERVICE_CANCELLED" } });
  } else {
    let left = refundedMinor;
    for (const l of off) {
      const back = left < l.totalMinor ? left : l.totalMinor;
      left -= back;
      await tx.invoiceLineCancellation.create({
        data: { id: uuidv7(), tenantId: ctx.tenant.id, invoiceId: inv.id, lineId: l.id, serviceId: l.serviceId, description: l.description, quantity: l.quantity, totalMinor: l.totalMinor, refundedMinor: back, cancelledById: ctx.principal.user.id },
        select: { id: true },
      });
    }
    await tx.invoiceLine.deleteMany({ where: { id: { in: off.map((l) => l.id) } } });
    const status = inv.status === "DRAFT" ? "DRAFT" : paid >= total ? "PAID" : paid > 0n ? "PARTIALLY_PAID" : "ISSUED";
    await tx.invoice.update({ where: { id: inv.id }, data: { subtotalMinor: subtotal, discountMinor: discount, totalMinor: total, paidMinor: paid, status }, select: { id: true } });
  }
  await auditClinic(tx, ctx, meta, {
    action: "invoice.service_cancelled",
    entityType: "Invoice",
    entityId: inv.id,
    metadata: { number: inv.number, services: off.map((l) => l.serviceId ?? "-"), amountMinor: (inv.totalMinor - total).toString(), refundedMinor: refundedMinor.toString(), currency: inv.currency },
  });
  return { removed: off.length, refundedMinor };
}

/** Refunds of the bill's payments, cash first (it is handed back from the drawer), then the latest ones. */
async function giveBack(tx: Tx, ctx: ClinicContext, inv: { id: string; branchId: string; currency: string }, amount: bigint, meta: RequestMeta) {
  if (!ctx.permissions.has("billing.refund")) throw new DomainError("errors.planServicePaid");
  const payments = (await tx.payment.findMany({ where: { invoiceId: inv.id }, orderBy: { receivedAt: "desc" } })).sort((a, b) => Number(b.method === "CASH") - Number(a.method === "CASH"));
  let left = amount;
  for (const p of payments) {
    if (left <= 0n) break;
    const can = p.amountMinor - p.refundedMinor;
    const part = can < left ? can : left;
    if (part <= 0n) continue;
    const shift = p.method === "CASH" ? await tx.cashShift.findFirst({ where: { branchId: inv.branchId, cashierId: ctx.principal.user.id, status: "OPEN" }, select: { id: true } }) : null;
    if (p.method === "CASH" && !shift) throw new DomainError("errors.openShiftFirst");
    await tx.refund.create({
      data: { id: uuidv7(), tenantId: ctx.tenant.id, paymentId: p.id, invoiceId: inv.id, amountMinor: part, reason: "SERVICE_NOT_PROVIDED", idempotencyKey: uuidv7(), cashShiftId: shift?.id, createdById: ctx.principal.user.id },
      select: { id: true },
    });
    await tx.payment.update({ where: { id: p.id }, data: { refundedMinor: p.refundedMinor + part }, select: { id: true } });
    await auditClinic(tx, ctx, meta, { action: "refund.recorded", entityType: "Invoice", entityId: inv.id, metadata: { paymentId: p.id, amountMinor: part.toString(), reason: "SERVICE_NOT_PROVIDED" } });
    left -= part;
  }
  // The payments do not add up to what the bill says was paid: never guess with money.
  if (left > 0n) throw new DomainError("errors.refundTooLarge");
}

async function takeOffWork(tx: Tx, ctx: ClinicContext, a: { patientId: string; serviceId: string; from: Date; to: Date }, meta: RequestMeta) {
  const day = { gte: a.from, lt: a.to };
  const still = await tx.invoiceLine.findMany({ where: { serviceId: { not: null }, invoice: { patientId: a.patientId, status: { not: "VOID" }, createdAt: day } }, select: { serviceId: true }, orderBy: { id: "asc" } });
  // Billed twice and taken off once: the work itself stays.
  if (still.some((l) => l.serviceId === a.serviceId)) return;
  const visits = await tx.appointment.findMany({ where: { patientId: a.patientId, startsAt: day, status: { notIn: ["CANCELLED", "NO_SHOW"] } }, select: { id: true, serviceId: true } });
  const own = visits.filter((v) => v.serviceId === a.serviceId);
  for (const v of own) {
    await tx.appointment.update({ where: { id: v.id }, data: { serviceId: still[0]?.serviceId ?? null }, select: { id: true } });
    await auditClinic(tx, ctx, meta, { action: "appointment.service_cancelled", entityType: "Appointment", entityId: v.id, metadata: { serviceId: a.serviceId } });
  }
  // The plan this visit took over must not put it back.
  const plans = await tx.nextVisitPlan.findMany({ where: { patientId: a.patientId, status: "USED", usedAppointmentId: { in: visits.map((v) => v.id) }, serviceIds: { has: a.serviceId } }, select: { id: true, serviceIds: true } });
  for (const p of plans) await tx.nextVisitPlan.update({ where: { id: p.id }, data: { serviceIds: p.serviceIds.filter((x) => x !== a.serviceId), updatedAt: new Date() }, select: { id: true } });
  // A lab test nobody collected yet leaves the lab's list as well.
  const orders = await tx.labOrder.findMany({ where: { patientId: a.patientId, orderedAt: day, status: "ORDERED", items: { some: { serviceId: a.serviceId } } }, select: { id: true, items: { select: { id: true, serviceId: true } } } });
  for (const o of orders) {
    if (o.items.every((i) => i.serviceId === a.serviceId)) {
      await tx.labOrder.update({ where: { id: o.id }, data: { status: "CANCELLED", cancelledAt: new Date() }, select: { id: true } });
      await auditClinic(tx, ctx, meta, { action: "lab.cancelled", entityType: "LabOrder", entityId: o.id });
    } else {
      await tx.labOrderItem.deleteMany({ where: { orderId: o.id, serviceId: a.serviceId } });
      await auditClinic(tx, ctx, meta, { action: "lab.test_cancelled", entityType: "LabOrder", entityId: o.id, metadata: { serviceId: a.serviceId } });
    }
  }
}
