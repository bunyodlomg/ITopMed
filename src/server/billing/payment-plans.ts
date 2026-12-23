import "server-only";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { parseMoney } from "@/lib/money";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { auditClinic, inClinic, requirePermission } from "../clinic/context";
import { patientByMrn } from "../patients/patients";
import { dbDateToLocalDate, isLocalDate, localDateToDbDate, todayIn } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { DomainError } from "../tenancy/provisioning";
import { splitDebt } from "./split-debt";

/**
 * Payment plans: a patient's present debt agreed to be paid in monthly parts.
 * A plan never moves money. Payments are taken at the cashier as always; what
 * is covered is read from the bills the plan was made for, oldest part first,
 * so a refund, a cancelled service or a payment always shows by itself.
 */
export const planSchema = z.object({
  mrn: z.string().trim().min(1, "validation.required").max(20, "validation.tooLong"),
  parts: z.coerce.number({ error: "validation.number" }).int("validation.wholeNumber").min(2, "validation.range").max(24, "validation.range"),
  firstDue: z.string().refine(isLocalDate, "validation.date"),
  /** Paid at once, before the parts (taken at the cashier separately); only lowers what is split. */
  downPayment: z.string().trim().default(""),
});

export async function createPaymentPlan(ctx: ClinicContext, raw: unknown, meta: RequestMeta): Promise<string> {
  requirePermission(ctx, "billing.payment");
  const input = planSchema.parse(raw);
  const today = todayIn(ctx.tenant.timezone);
  if (input.firstDue < today || input.firstDue > `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`) throw new DomainError("errors.planFirstDate");
  const id = uuidv7();
  await inClinic(ctx, async (tx) => {
    const patient = await patientByMrn(tx, ctx, input.mrn);
    const bills = await tx.invoice.findMany({
      where: { tenantId: ctx.tenant.id, patientId: patient.id, status: { in: ["ISSUED", "PARTIALLY_PAID"] }, ...(ctx.branchIds ? { branchId: { in: ctx.branchIds } } : {}) },
      select: { id: true, totalMinor: true, paidMinor: true, currency: true },
    });
    const debt = bills.reduce((s, b) => s + b.totalMinor - b.paidMinor, 0n);
    if (debt <= 0n) throw new DomainError("errors.noDebt");
    const currency = bills[0]!.currency;
    if (bills.some((b) => b.currency !== currency)) throw new DomainError("errors.currencyMismatch");
    const down = input.downPayment ? parseMoney(input.downPayment, currency) : 0n;
    if (down === null || down < 0n || down >= debt) throw new DomainError("errors.invalidAmount");
    const parts = splitDebt(debt - down, input.parts, input.firstDue, currency);
    if (!parts) throw new DomainError("errors.planTooSmall");

    // An earlier plan that is paid up makes room for the new one; an unpaid one has to be closed by a person.
    const old = await tx.paymentPlan.findFirst({ where: { tenantId: ctx.tenant.id, patientId: patient.id, closedAt: null } });
    if (old) {
      const left = await tx.invoice.aggregate({ where: { id: { in: old.invoiceIds }, status: { in: ["ISSUED", "PARTIALLY_PAID"] } }, _count: true });
      if (left._count > 0) throw new DomainError("errors.planExists");
      await tx.paymentPlan.updateMany({ where: { id: old.id }, data: { closedAt: new Date(), closedById: ctx.principal.user.id } });
    }
    const rows = down > 0n ? [{ dueOn: today, amountMinor: down }, ...parts] : parts;
    await tx.paymentPlan.create({ data: { id, tenantId: ctx.tenant.id, patientId: patient.id, invoiceIds: bills.map((b) => b.id), totalMinor: debt, currency, createdById: ctx.principal.user.id } });
    await tx.paymentPlanPart.createMany({ data: rows.map((p, i) => ({ id: uuidv7(), tenantId: ctx.tenant.id, planId: id, seq: i + 1, dueOn: localDateToDbDate(p.dueOn), amountMinor: p.amountMinor })) });
    await auditClinic(tx, ctx, meta, { action: "payment_plan.created", entityType: "PaymentPlan", entityId: id, metadata: { totalMinor: debt.toString(), parts: rows.length, currency } });
  }).catch((e) => {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") throw new DomainError("errors.planExists");
    throw e;
  });
  return id;
}

/** Ends a plan (the debt itself stays on the bills). */
export async function closePaymentPlan(ctx: ClinicContext, planId: string, meta: RequestMeta) {
  requirePermission(ctx, "billing.payment");
  await inClinic(ctx, async (tx) => {
    const r = await tx.paymentPlan.updateMany({ where: { id: z.uuid().parse(planId), tenantId: ctx.tenant.id, closedAt: null }, data: { closedAt: new Date(), closedById: ctx.principal.user.id } });
    if (r.count !== 1) throw new DomainError("errors.notFound");
    await auditClinic(tx, ctx, meta, { action: "payment_plan.closed", entityType: "PaymentPlan", entityId: planId });
  });
}

export type PartStatus = "PAID" | "PARTLY" | "OVERDUE" | "DUE_TODAY" | "WAITING";

/** Open plans, those with an overdue part first. */
export async function listPaymentPlans(ctx: ClinicContext) {
  requirePermission(ctx, "billing.read");
  const today = todayIn(ctx.tenant.timezone);
  const [plans, bills] = await inClinic(ctx, async (tx) => {
    const plans = await tx.paymentPlan.findMany({
      where: { tenantId: ctx.tenant.id, closedAt: null },
      include: { parts: { orderBy: { seq: "asc" } }, patient: { select: { id: true, mrn: true, lastName: true, firstName: true, middleName: true, phone: true } } },
      orderBy: { createdAt: "desc" },
      take: 500,
    });
    const ids = plans.flatMap((p) => p.invoiceIds);
    const bills = await tx.invoice.findMany({ where: { tenantId: ctx.tenant.id, id: { in: ids }, status: { in: ["ISSUED", "PARTIALLY_PAID"] } }, select: { id: true, totalMinor: true, paidMinor: true } });
    return [plans, bills] as const;
  });
  const left = new Map(bills.map((b) => [b.id, b.totalMinor - b.paidMinor]));
  const rows = plans.map((p) => {
    const owed = p.invoiceIds.reduce((s, id) => s + (left.get(id) ?? 0n), 0n);
    let covered = p.totalMinor > owed ? p.totalMinor - owed : 0n;
    let overdueMinor = 0n;
    const parts = p.parts.map((x) => {
      const paid = covered >= x.amountMinor ? x.amountMinor : covered;
      covered -= paid;
      const dueOn = dbDateToLocalDate(x.dueOn);
      const rest = x.amountMinor - paid;
      if (rest > 0n && dueOn < today) overdueMinor += rest;
      const status: PartStatus = rest === 0n ? "PAID" : dueOn < today ? "OVERDUE" : dueOn === today ? "DUE_TODAY" : paid > 0n ? "PARTLY" : "WAITING";
      return { seq: x.seq, dueOn, amountMinor: x.amountMinor, restMinor: rest, status };
    });
    return { id: p.id, patient: p.patient, currency: p.currency, totalMinor: p.totalMinor, leftMinor: owed, overdueMinor, next: parts.find((x) => x.restMinor > 0n) ?? null, parts };
  });
  const rank = (r: (typeof rows)[number]) => (r.overdueMinor > 0n ? 0 : r.next ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b) || (a.next?.dueOn ?? "9").localeCompare(b.next?.dueOn ?? "9"));
}
