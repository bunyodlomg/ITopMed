import "server-only";
import { z } from "zod";
import { parseMoney } from "@/lib/money";
import { RELIEF_REASONS, reliefPerLine, reliefRoom, type ReliefBill, type ReliefReason } from "@/lib/relief";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, branchWhere, inClinic } from "../clinic/context";
import { policyIn } from "../clinic/policy";
import type { Tx } from "../db";
import { lockPatientPapers } from "../emr/handover";
import { DomainError } from "../errors";
import { addDays, localToInstant, todayIn } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { nextInvoiceNumber, statusFor } from "./billing";

/**
 * Relief for a patient who cannot pay, or has less than it costs: staff say what the patient will pay
 * (nothing, or a part) and the rest is waived, so that no debt is left.
 *
 * An issued bill is never changed (the database refuses it). It is voided as "issued again" and a new bill
 * takes its place: the same services, days and visit, the chosen ones cheaper (discountKind RELIEF, with who
 * allowed it). What was already paid moves onto the new bill the way moveCredit does it, so takings, shifts
 * and reports do not change. Money already paid is never given back by a relief.
 *
 * Who: billing.free_visit, the clinic's permission for letting a patient go free by one's own decision, with a
 * reason. The owner's discount limit holds here too. Somebody who does not work with bills (a doctor given
 * the permission) helps their own patients of today only. Every relief is audited (sums, never the note).
 */

const uuid = z.uuid();
export const reliefSchema = z.object({
  patientId: uuid,
  lineIds: z.array(uuid).min(1, "errors.noServicesChosen").max(200),
  /** What the patient will still pay for the chosen services; empty = nothing. */
  pays: z.string().trim().max(30).default(""),
  reason: z.enum(RELIEF_REASONS, "validation.required"),
  note: z.string().trim().max(200, "validation.tooLong").default(""),
});

const REASON_TEXT: Record<ReliefReason, string> = { HARDSHIP: "Yengillik: sharoiti og'ir", SHORT_OF_MONEY: "Yengillik: puli yetmadi", OTHER: "Yengillik" };

export const mayGiveRelief = (ctx: ClinicContext) => ctx.permissions.has("billing.free_visit");

async function mayHelp(tx: Tx, ctx: ClinicContext, patientId: string): Promise<boolean> {
  if (!mayGiveRelief(ctx)) return false;
  if (ctx.permissions.has("billing.read") || ctx.permissions.has("billing.invoice")) return true;
  const me = await tx.doctorProfile.findUnique({ where: { membershipId: ctx.membershipId }, select: { id: true } });
  if (!me) return false;
  const from = localToInstant(todayIn(ctx.tenant.timezone), 0, ctx.tenant.timezone);
  const to = localToInstant(addDays(todayIn(ctx.tenant.timezone), 1), 0, ctx.tenant.timezone);
  const visits = await tx.appointment.count({ where: { tenantId: ctx.tenant.id, patientId, doctorProfileId: me.id, startsAt: { gte: from, lt: to }, status: { notIn: ["CANCELLED", "NO_SHOW"] } } });
  return visits > 0 || (await tx.encounter.count({ where: { tenantId: ctx.tenant.id, patientId, doctorProfileId: me.id, status: "OPEN" } })) > 0;
}

function openBills(tx: Tx, ctx: ClinicContext, patientId: string) {
  return tx.invoice.findMany({
    where: { tenantId: ctx.tenant.id, patientId, status: { in: ["ISSUED", "PARTIALLY_PAID"] }, ...branchWhere(ctx) },
    include: { lines: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
    orderBy: [{ issuedAt: "asc" }, { id: "asc" }],
  });
}
type Bill = Awaited<ReturnType<typeof openBills>>[number];

const forRelief = (b: Bill): ReliefBill => ({ id: b.id, openMinor: b.totalMinor - b.paidMinor, lines: b.lines.map((l) => ({ id: l.id, totalMinor: l.totalMinor })) });

export interface ReliefOffer {
  currency: string;
  owedMinor: bigint;
  bills: { id: string; openMinor: bigint; lines: { id: string; name: string; totalMinor: bigint }[] }[];
}

/** The unpaid services a relief can be given on; null when there is nothing to waive or this person may not. */
export async function reliefOffer(ctx: ClinicContext, patientId: string): Promise<ReliefOffer | null> {
  if (!mayGiveRelief(ctx) || !uuid.safeParse(patientId).success) return null;
  return inClinic(ctx, async (tx) => {
    const bills = await openBills(tx, ctx, patientId);
    if (!bills.length || !(await mayHelp(tx, ctx, patientId))) return null;
    return {
      currency: bills[0]!.currency,
      owedMinor: bills.reduce((s, b) => s + b.totalMinor - b.paidMinor, 0n),
      bills: bills.map((b) => ({ id: b.id, openMinor: b.totalMinor - b.paidMinor, lines: b.lines.filter((l) => l.totalMinor > 0n).map((l) => ({ id: l.id, name: l.description, totalMinor: l.totalMinor })) })),
    };
  });
}

/** Waives what the patient cannot pay. Returns the sum waived and what is left to pay on all open bills. */
export async function giveRelief(ctx: ClinicContext, raw: unknown, meta: RequestMeta): Promise<{ waivedMinor: bigint; leftMinor: bigint; currency: string }> {
  if (!mayGiveRelief(ctx)) throw new DomainError("errors.forbidden");
  const input = reliefSchema.parse(raw);
  return inClinic(ctx, async (tx) => {
    await lockPatientPapers(tx, input.patientId);
    // The cashier may be taking the money at this moment.
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE "tenantId" = ${ctx.tenant.id}::uuid AND "patientId" = ${input.patientId}::uuid AND status IN ('ISSUED', 'PARTIALLY_PAID') ORDER BY id FOR UPDATE`;
    const bills = await openBills(tx, ctx, input.patientId);
    if (!bills.length) throw new DomainError("errors.noDebt");
    if (!(await mayHelp(tx, ctx, input.patientId))) throw new DomainError("errors.notYourPatient");
    const currency = bills[0]!.currency;
    if (bills.some((b) => b.currency !== currency)) throw new DomainError("errors.currencyMismatch");
    const chosen = new Set(input.lineIds);
    const known = new Set(bills.flatMap((b) => b.lines.map((l) => l.id)));
    // Somebody changed the bill a moment ago: what was on the screen is no longer what is owed.
    if ([...chosen].some((id) => !known.has(id))) throw new DomainError("errors.reliefChanged");

    const pays = input.pays ? parseMoney(input.pays, currency) : 0n;
    if (pays === null || pays < 0n) throw new DomainError("errors.invalidAmount");
    if (pays >= reliefRoom(bills.map(forRelief), chosen)) throw new DomainError("errors.reliefNothing");
    const less = reliefPerLine(bills.map(forRelief), chosen, pays);

    const policy = await policyIn(tx, ctx.tenant.id);
    let waivedMinor = 0n;
    for (const b of bills) {
      for (const l of b.lines) {
        const off = less.get(l.id);
        if (!off) continue;
        waivedMinor += off;
        // The owner's limit holds for everyone but the owner, as for any discount.
        if (!ctx.roleKeys.includes("clinic_owner") && (l.discountMinor + off) * 100n > l.unitPriceMinor * BigInt(l.quantity) * BigInt(policy.maxDiscountPercent)) throw new DomainError("errors.discountOverLimit");
      }
    }

    const reason = [REASON_TEXT[input.reason], input.note].filter(Boolean).join(". ").slice(0, 300);
    for (const b of bills) {
      if (b.lines.some((l) => less.has(l.id))) await issueAgain(tx, ctx, b, less, reason, input.reason, meta);
    }
    const left = await openBills(tx, ctx, input.patientId);
    return { waivedMinor, leftMinor: left.reduce((s, b) => s + b.totalMinor - b.paidMinor, 0n), currency };
  });
}

async function issueAgain(tx: Tx, ctx: ClinicContext, old: Bill, less: Map<string, bigint>, reason: string, reasonKey: ReliefReason, meta: RequestMeta) {
  const tenantId = ctx.tenant.id;
  const id = uuidv7();
  const subtotalMinor = old.subtotalMinor;
  const waived = old.lines.reduce((s, l) => s + (less.get(l.id) ?? 0n), 0n);
  const discountMinor = old.discountMinor + waived;
  const totalMinor = subtotalMinor - discountMinor;
  // It stands where the old one stood: same days (reports, the free return period), same author.
  await tx.invoice.create({
    data: { id, tenantId, patientId: old.patientId, branchId: old.branchId, currency: old.currency, createdById: old.createdById, createdAt: old.createdAt, debtApprovedAt: old.debtApprovedAt, debtApprovedById: old.debtApprovedById },
    select: { id: true },
  });
  for (const l of old.lines) {
    const off = less.get(l.id) ?? 0n;
    await tx.invoiceLine.create({
      data: {
        id: uuidv7(),
        tenantId,
        invoiceId: id,
        serviceId: l.serviceId,
        description: l.description,
        quantity: l.quantity,
        unitPriceMinor: l.unitPriceMinor,
        discountMinor: l.discountMinor + off,
        totalMinor: l.totalMinor - off,
        discountKind: off > 0n ? "RELIEF" : l.discountKind,
        discountReason: off > 0n ? reason : l.discountReason,
        discountApprovedById: off > 0n ? ctx.principal.user.id : l.discountApprovedById,
        createdById: l.createdById,
        createdAt: l.createdAt,
      },
      select: { id: true },
    });
  }
  const number = await nextInvoiceNumber(tx, ctx);
  await tx.invoice.update({ where: { id }, data: { subtotalMinor, discountMinor, totalMinor, number, issuedAt: old.issuedAt, status: totalMinor === 0n ? "PAID" : "ISSUED" }, select: { id: true } });

  // What was paid goes with the services: no money moves, so a refund and a payment marked as moved.
  let paid = 0n;
  if (old.paidMinor > 0n) {
    for (const p of await tx.payment.findMany({ where: { tenantId, invoiceId: old.id }, orderBy: [{ receivedAt: "asc" }, { id: "asc" }] })) {
      const part = p.amountMinor - p.refundedMinor;
      if (part <= 0n) continue;
      await tx.refund.create({ data: { id: uuidv7(), tenantId, paymentId: p.id, invoiceId: old.id, amountMinor: part, reason: "MOVED_TO_BILL", idempotencyKey: uuidv7(), createdById: ctx.principal.user.id }, select: { id: true } });
      await tx.payment.update({ where: { id: p.id }, data: { refundedMinor: p.amountMinor }, select: { id: true } });
      const paymentId = uuidv7();
      await tx.payment.create({
        data: { id: paymentId, tenantId, invoiceId: id, branchId: old.branchId, amountMinor: part, currency: old.currency, method: p.method, externalRef: p.externalRef, idempotencyKey: uuidv7(), receivedById: p.receivedById, receivedAt: p.receivedAt, movedFromId: p.id },
        select: { id: true },
      });
      paid += part;
      await auditClinic(tx, ctx, meta, { action: "payment.moved", entityType: "Invoice", entityId: id, metadata: { fromInvoiceId: old.id, fromPaymentId: p.id, paymentId, amountMinor: part.toString(), currency: old.currency } });
    }
    // The payments do not add up to what the bill says was paid: never guess with money.
    if (paid !== old.paidMinor) throw new DomainError("errors.refundTooLarge");
  }
  // The visit belongs to one bill: the old one lets it go first.
  await tx.invoice.update({ where: { id: old.id }, data: { status: "VOID", voidedAt: new Date(), voidReason: "REISSUED", paidMinor: 0n, appointmentId: null }, select: { id: true } });
  await tx.invoice.update({ where: { id }, data: { appointmentId: old.appointmentId, paidMinor: paid, ...(totalMinor > 0n ? { status: statusFor(totalMinor, paid) } : {}) }, select: { id: true } });
  await auditClinic(tx, ctx, meta, { action: "invoice.voided", entityType: "Invoice", entityId: old.id, metadata: { reason: "REISSUED" } });
  await auditClinic(tx, ctx, meta, {
    action: "invoice.relief_given",
    entityType: "Invoice",
    entityId: id,
    metadata: { number, insteadOf: old.number, waivedMinor: waived.toString(), leftMinor: (totalMinor - paid).toString(), currency: old.currency, reason: reasonKey },
  });

  // Parts agreed on the old debt no longer add up: that plan ends (a new one can be made for what is left).
  const plans = await tx.paymentPlan.findMany({ where: { tenantId, patientId: old.patientId, closedAt: null, invoiceIds: { has: old.id } }, select: { id: true } });
  for (const p of plans) {
    await tx.paymentPlan.updateMany({ where: { id: p.id, tenantId, closedAt: null }, data: { closedAt: new Date(), closedById: ctx.principal.user.id } });
    await auditClinic(tx, ctx, meta, { action: "payment_plan.closed", entityType: "PaymentPlan", entityId: p.id, metadata: { reason: "relief" } });
  }
}
