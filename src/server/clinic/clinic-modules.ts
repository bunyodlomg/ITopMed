import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { Tx } from "../db";
import type { ModuleKey } from "../modules/catalog";

/** Modules the clinic's plan includes. */
export async function planModules(tx: Tx, tenantId: string): Promise<Set<string>> {
  const sub = await tx.subscription.findUnique({ where: { tenantId }, select: { planId: true } });
  const plan = sub ? await tx.plan.findUnique({ where: { id: sub.planId }, select: { modules: true } }) : null;
  return new Set(plan?.modules ?? []);
}

export async function writeModule(tx: Tx, ctx: ClinicContext, key: ModuleKey, enabled: boolean) {
  await tx.tenantModule.upsert({
    where: { tenantId_moduleKey: { tenantId: ctx.tenant.id, moduleKey: key } },
    create: { tenantId: ctx.tenant.id, moduleKey: key, enabled, updatedById: ctx.principal.user.id },
    update: { enabled, updatedById: ctx.principal.user.id },
  });
}
