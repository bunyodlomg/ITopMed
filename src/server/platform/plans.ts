import "server-only";
import { z } from "zod";
import { parseMoney } from "@/lib/money";
import { recordAudit } from "../audit";
import type { PlatformPrincipal, RequestMeta } from "../auth/platform-auth";
import { platformDb, withPlatform } from "../db";
import { DomainError } from "../errors";
import { hashIp } from "../security/crypto";

/** Plan prices and limits, set by the SuperAdmin in the console (the seed never overwrites them). */

function requireSuperAdmin(actor: PlatformPrincipal) {
  if (actor.user.role !== "SUPER_ADMIN") throw new DomainError("errors.forbidden");
}

export async function listPlans(actor: PlatformPrincipal) {
  requireSuperAdmin(actor);
  const plans = await platformDb().plan.findMany({ where: { isActive: true }, orderBy: { maxUsers: { sort: "asc", nulls: "last" } } });
  const paying = await platformDb().subscription.groupBy({ by: ["planId"], where: { status: "ACTIVE", tenant: { status: "ACTIVE" } }, _count: { _all: true } });
  const n = new Map(paying.map((r) => [r.planId, r._count._all]));
  return plans.map((p) => ({ ...p, billedClinics: n.get(p.id) ?? 0 }));
}

const limit = z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : v), z.coerce.number().int("validation.range").min(1, "validation.range").max(100_000, "validation.range").nullable());

export const planSchema = z.object({
  price: z.string().trim().min(1, "validation.required"),
  maxUsers: limit,
  maxBranches: limit,
  trialDays: z.coerce.number().int("validation.range").min(0, "validation.range").max(365, "validation.range"),
  confirm: z.unknown().optional(),
});

/**
 * Changes a plan. Invoices already issued keep their amount; clinics on the plan
 * without an invoice for this month get one within the hour, so a new price that
 * concerns running clinics must be confirmed.
 */
export async function updatePlan(actor: PlatformPrincipal, code: string, raw: unknown, meta: RequestMeta): Promise<void> {
  requireSuperAdmin(actor);
  const input = planSchema.parse(raw);
  await withPlatform(async (tx) => {
    const plan = await tx.plan.findFirst({ where: { code, isActive: true } });
    if (!plan) throw new DomainError("errors.planNotFound");
    const price = parseMoney(input.price, plan.currency);
    if (price === null) throw new DomainError("validation.amount");
    if (price !== plan.priceMonthlyMinor && price > 0n && input.confirm !== "yes") {
      const billed = await tx.subscription.count({ where: { planId: plan.id, status: "ACTIVE", tenant: { status: "ACTIVE" } } });
      if (billed > 0) throw new DomainError("validation.confirmRequired");
    }
    await tx.plan.update({ where: { id: plan.id }, data: { priceMonthlyMinor: price, maxUsers: input.maxUsers, maxBranches: input.maxBranches, trialDays: input.trialDays } });
    await recordAudit(tx, {
      actorType: "PLATFORM_USER",
      actorId: actor.user.id,
      action: "plan.updated",
      entityType: "Plan",
      entityId: plan.id,
      ipHash: hashIp(meta.ip),
      userAgent: meta.userAgent,
      metadata: { plan: code, priceMinor: price.toString(), maxUsers: input.maxUsers, maxBranches: input.maxBranches, trialDays: input.trialDays },
    });
  });
}
