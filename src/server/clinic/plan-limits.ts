import "server-only";
import type { ClinicContext } from "../auth/clinic-auth";
import type { Tx } from "../db";
import { DomainError } from "../errors";

/**
 * The plan's limits, checked when a clinic ADDS a person or a branch. A clinic
 * already over its limit keeps working as it is; it only cannot grow further
 * until ITop Med raises the limit or changes the plan.
 */
async function plan(tx: Tx, ctx: ClinicContext) {
  // One addition at a time per clinic, so two at once cannot both take the last place.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plan-limit:${ctx.tenant.id}`}, 0))`;
  const s = await tx.subscription.findUnique({ where: { tenantId: ctx.tenant.id }, select: { plan: { select: { maxUsers: true, maxBranches: true } } } });
  return s?.plan ?? null;
}

export async function assertRoomForStaff(tx: Tx, ctx: ClinicContext) {
  const max = (await plan(tx, ctx))?.maxUsers;
  if (max == null) return;
  if ((await tx.membership.count({ where: { tenantId: ctx.tenant.id, status: "ACTIVE" } })) >= max) throw new DomainError("errors.planStaffLimit");
}

export async function assertRoomForBranch(tx: Tx, ctx: ClinicContext) {
  const max = (await plan(tx, ctx))?.maxBranches;
  if (max == null) return;
  if ((await tx.branch.count({ where: { tenantId: ctx.tenant.id, archivedAt: null } })) >= max) throw new DomainError("errors.planBranchLimit");
}
