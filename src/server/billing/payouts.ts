import "server-only";
import { z } from "zod";
import type { ClinicContext } from "../auth/clinic-auth";
import type { RequestMeta } from "../auth/platform-auth";
import { assertBranch, auditClinic, inClinic, requirePermission } from "../clinic/context";
import { sequential } from "../db";
import { DomainError } from "../errors";
import { addDays, dbDateToLocalDate, isLocalDate, localDateToDbDate, todayIn } from "../scheduling/time";
import { uuidv7 } from "../security/crypto";
import { doctorsEarnings } from "./earnings";
import { parseMoney } from "@/lib/money";
import { addMonths } from "./split-debt";

/**
 * What each staff member was paid for a month. A payout is an ordinary SALARY expense that names the
 * person and the month, so reports, the expense list and its "cancel" work on it without a second ledger.
 * For doctors the month's share (their percent of the money received) stands beside what was paid.
 */
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
export const isMonth = (v: unknown): v is string => typeof v === "string" && MONTH.test(v);

export interface PayoutRow {
  membershipId: string;
  name: string;
  currency: string;
  /** Money received for the doctor's patients, their percent and share; null for staff without a share. */
  net: bigint | null;
  percent: number | null;
  share: bigint | null;
  paid: bigint;
  /** share − paid; negative = paid more than the share. Null when there is no share to compare with. */
  left: bigint | null;
}

const memberName = { user: { select: { fullName: true } } } as const;

/** One month: everybody with a share or a payout, and the active staff for the form. */
export async function monthPayouts(ctx: ClinicContext, month: string): Promise<{ rows: PayoutRow[]; staff: { id: string; name: string }[] }> {
  requirePermission(ctx, "finance.manage");
  if (!isMonth(month)) throw new DomainError("errors.invalidInput");
  const first = `${month}-01`;
  const earned = await doctorsEarnings(ctx, first, addDays(addMonths(first, 1), -1));
  const [paid, members] = await inClinic(ctx, (tx) =>
    sequential([
      tx.expense.groupBy({ by: ["staffMembershipId", "currency"], where: { tenantId: ctx.tenant.id, salaryMonth: localDateToDbDate(first), staffMembershipId: { not: null }, voidedAt: null }, _sum: { amountMinor: true } }),
      tx.membership.findMany({ where: { tenantId: ctx.tenant.id }, select: { id: true, status: true, ...memberName } }),
    ] as const),
  );
  const names = new Map(members.map((m) => [m.id, m.user.fullName]));
  const rows = new Map<string, PayoutRow>();
  for (const e of earned) {
    rows.set(`${e.membershipId}:${e.currency}`, { membershipId: e.membershipId, name: e.doctor, currency: e.currency, net: e.net, percent: e.percent, share: e.share, paid: 0n, left: e.share });
  }
  for (const p of paid) {
    const key = `${p.staffMembershipId}:${p.currency}`;
    const row = rows.get(key) ?? { membershipId: p.staffMembershipId!, name: names.get(p.staffMembershipId!) ?? "—", currency: p.currency, net: null, percent: null, share: null, paid: 0n, left: null };
    const sum = p._sum.amountMinor ?? 0n;
    rows.set(key, { ...row, paid: sum, left: row.share === null ? null : row.share - sum });
  }
  return {
    rows: [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.currency.localeCompare(b.currency)),
    staff: members.filter((m) => m.status === "ACTIVE").map((m) => ({ id: m.id, name: m.user.fullName })).sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export const payoutSchema = z.object({
  staffId: z.uuid("validation.required"),
  month: z.string().regex(MONTH, "validation.date"),
  amount: z.string(),
  spentOn: z.string().refine(isLocalDate, "validation.date"),
  branchId: z.union([z.literal("").transform(() => undefined), z.uuid()]).optional(),
  description: z
    .string()
    .trim()
    .max(300, "validation.tooLong")
    .transform((v) => (v === "" ? undefined : v))
    .optional(),
});

/** Records money handed to a staff member, in the clinic's currency. Audited like every expense. */
export async function recordPayout(ctx: ClinicContext, raw: unknown, meta: RequestMeta) {
  requirePermission(ctx, "finance.manage");
  const input = payoutSchema.parse(raw);
  if (input.branchId) assertBranch(ctx, input.branchId);
  const currency = ctx.tenant.currency;
  const amount = parseMoney(input.amount, currency);
  if (amount === null || amount <= 0n) throw new DomainError("errors.invalidAmount");
  if (input.spentOn > todayIn(ctx.tenant.timezone)) throw new DomainError("errors.payoutInFuture");
  const id = uuidv7();
  await inClinic(ctx, async (tx) => {
    const member = await tx.membership.findFirst({ where: { id: input.staffId, tenantId: ctx.tenant.id }, select: { id: true } });
    if (!member) throw new DomainError("errors.notFound");
    await tx.expense.create({
      data: {
        id,
        tenantId: ctx.tenant.id,
        branchId: input.branchId,
        category: "SALARY",
        amountMinor: amount,
        currency,
        spentOn: localDateToDbDate(input.spentOn),
        description: input.description,
        staffMembershipId: member.id,
        salaryMonth: localDateToDbDate(`${input.month}-01`),
        createdById: ctx.principal.user.id,
      },
    });
    await auditClinic(tx, ctx, meta, { action: "expense.recorded", entityType: "Expense", entityId: id, metadata: { category: "SALARY", amountMinor: amount.toString(), currency, staffMembershipId: member.id, month: input.month } });
  });
  return id;
}

/** The signed-in person's own payouts, newest first. Nobody else's are ever read here. */
export async function myPayouts(ctx: ClinicContext) {
  const rows = await inClinic(ctx, (tx) =>
    tx.expense.findMany({
      where: { tenantId: ctx.tenant.id, staffMembershipId: ctx.membershipId, voidedAt: null },
      orderBy: [{ spentOn: "desc" }, { createdAt: "desc" }],
      take: 24,
      select: { id: true, amountMinor: true, currency: true, spentOn: true, salaryMonth: true },
    }),
  );
  return rows.map((r) => ({ ...r, month: r.salaryMonth ? dbDateToLocalDate(r.salaryMonth).slice(0, 7) : null }));
}
